import { CallHandler, Controller, ExecutionContext, Injectable, NestInterceptor, Sse, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { interval, map, merge, of, Subject, takeUntil, tap, timer } from 'rxjs';
import { CurrentUser, RequestUser } from './decorators/current-user.decorator';

// Single API process. Send only invalidations. All data is read again through guarded endpoints.
export function changeTopic(path: string) {
  const route = path.replace(/^\/api\/v1\//,'').replace(/^\//,'').split('/');
  switch (route[0]) {
    case 'transfers': return 'transfers';
    case 'audits': return 'audits';
    case 'staff-records': return route[1]==='leave' ? 'team' : undefined;
    case 'attendance': return 'team';
    case 'pos': return route[1] === 'roster' ? 'team' : 'drawer';
    case 'reports': return route[1] === 'notifications' ? 'inbox' : undefined;
    case 'sales': return route[1]==='quote'?undefined:'stock';
    case 'costing': case 'products': case 'inventory': case 'trade': case 'receiving': return 'stock';
  }
}

@Injectable()
export class LiveUpdates implements NestInterceptor {
  private readonly changes = new Subject<string>();
  readonly events = this.changes.asObservable();

  intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest();
    const topic = request.user && ['PUT','PATCH','DELETE','POST'].includes(request.method)
      ? changeTopic(request.path) : undefined;
    return topic ? next.handle().pipe(tap(() => this.changes.next(topic))) : next.handle();
  }
}

@Controller('updates')
@UseGuards(AuthGuard('jwt'))
export class UpdatesController {
  constructor(private readonly updates: LiveUpdates) {}

  @Sse('stream')
  stream(@CurrentUser() actor: RequestUser) {
    const lifetime = Math.min(600_000, (actor.expiresAt ?? Date.now()+600_000) - Date.now());
    return merge(of('ready'), this.updates.events, interval(20_000).pipe(map(()=>'ping')))
      .pipe(takeUntil(timer(Math.max(0,lifetime))), map(data => ({data})));
  }
}
