import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Role } from '@prisma/client';
import { IsString, Matches, MaxLength } from 'class-validator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { PrismaService } from '../../prisma/prisma.service';

class BrandInput {
  @IsString()
  @Matches(/\S/)
  @MaxLength(48)
  name: string;
}

@Controller('workspace-brand')
export class BrandController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  async read() {
    const brand = await this.db.workspaceBrand.findUnique({ where: { id: 1 } });
    return { data: { name: brand?.name ?? 'Premium Retail' } };
  }

  @Patch()
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.SUPER_ADMIN)
  async update(@Body() input: BrandInput) {
    const name = input.name.trim();
    return { data: await this.db.workspaceBrand.upsert({ where: { id: 1 }, create: { name }, update: { name } }) };
  }
}
