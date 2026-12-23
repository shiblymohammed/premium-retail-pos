import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { JwtPayload } from '../auth.service';
import type { PermissionOverrides } from '../../../common/decorators/permission.decorator';
import { UsersService } from '../../users/users.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(config: ConfigService, private readonly usersService: UsersService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('JWT_SECRET'),
      algorithms: ['HS256'],
    });
  }

  /**
   * Passport calls this after JWT signature verification succeeds.
   * The returned object is attached to request.user.
   */
  async validate(payload: JwtPayload & {exp?:number}) {
    const user = await this.usersService.findById(payload.sub);
    if (!user || !user.isActive) {
      throw new UnauthorizedException('User account is inactive');
    }
    if (payload.sessionVersion !== user.sessionVersion) {
      throw new UnauthorizedException('Session has been signed out or replaced');
    }

    const locationIds = await this.usersService.getUserLocationIds(user.id);
    return {
      userId: user.id,
      ...(payload.exp && { expiresAt: payload.exp * 1000 }),
      email: user.email,
      role: user.role,
      locationIds,
      permissionOverrides: user.permissionOverrides as PermissionOverrides,
    };
  }
}
