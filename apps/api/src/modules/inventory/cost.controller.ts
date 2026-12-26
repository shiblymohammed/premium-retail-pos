import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Prisma, Role } from '@prisma/client';
import { IsString, IsOptional, MaxLength, Matches, IsIn } from 'class-validator';
import { CurrentUser, RequestUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators';
import { Permission } from '../../common/decorators/permission.decorator';
import { RolesGuard } from '../../common/guards';
import { PrismaService } from '../../prisma/prisma.service';
import { calculateWeeks } from './weekly-cost';

class Revision {
  @IsString() companyId: string;
  @IsIn(['week', 'opening', 'receipt']) kind: string;
  @IsOptional() @IsString() variantId?: string;
  @IsOptional() @IsString() lineId?: string;
  @Matches(/^\d{1,10}(\.\d{1,6})?$/) amount: string;
  @IsString() @MaxLength(300) reason: string;
}
import { loadWeeklyCosts, resolvePrice } from './pricing';
@Controller('costing')
@UseGuards(AuthGuard('jwt'), RolesGuard)
export class CostController {
  constructor(private db: PrismaService) {}

  @Post('revisions')
  @Roles(Role.SUPER_ADMIN)
  async revise(@Body() input: Revision, @CurrentUser() actor: RequestUser) {
    const { kind, companyId, amount } = input;
    const reason = input.reason.trim();
    if (!reason) throw new BadRequestException('Enter a reason for the change');
    await this.db.$transaction(async (tx) => {
      const variantId = kind === 'week' ? null : input.variantId;
      const lineId = kind === 'receipt' ? input.lineId : null;
      if (kind === 'week') {
        if (!/^[1-7]$/.test(amount)) throw new BadRequestException('Select a weekday');
        await tx.company.update({ where: { id: companyId }, data: { costWeekDay: Number(amount) } });
      } else {
        if (!variantId || !(await tx.variant.findUnique({ where: { id: variantId } })))
          throw new BadRequestException('Choose a valid SKU');
        if (kind === 'receipt') {
          const company = await tx.company.findUnique({ where: { id: companyId } });
          if (
            !lineId ||
            !company ||
            !(await tx.supplierReceiptLine.findFirst({
              where: {
                id: lineId,
                variantId,
                receipt: { location: { companyId }, confirmedAt: { gte: company.costStart } },
              },
            }))
          )
            throw new BadRequestException('Invalid receipt line');
        }
      }
      await tx.costRevision.create({
        data: { variantId, lineId, companyId, amount, reason, actorId: actor.userId },
      });
    });
    return { data: true };
  }

  @Get()
  @Roles(Role.SUPER_ADMIN)
  @Permission('products.cost')
  async list(
    @CurrentUser() actor: RequestUser,
    @Query('locationId') locationId?: string,
    @Query('variantId') variantId?: string,
    @Query('preview') preview?: string,
  ) {
    const admin = actor.role === Role.SUPER_ADMIN;
    if (!admin && locationId && !actor.locationIds.includes(locationId)) throw new ForbiddenException();
    return this.db.$transaction(
      async (tx) => {
        const locations = await tx.location.findMany({
          where: locationId
            ? { id: locationId }
            : { isActive: true, ...(!admin && { id: { in: actor.locationIds } }) },
          select: { id: true, name: true, companyId: true },
        });
        const ids = [...new Set(locations.map((l) => l.companyId))];
        if (ids.length !== 1) throw new BadRequestException('Choose a location in one company');
        const companyId = ids[0];
        const { lines, balances, changes, revisions, today, costStart, currency, costWeekDay } =
          await loadWeeklyCosts(tx, companyId, variantId ? [variantId] : undefined);
        const variants = await tx.variant.findMany({
          where: variantId ? { id: variantId } : { isActive: true, product: { isActive: true } },
          select: {
            id: true,
            sku: true,
            name: true,
            product: {
              select: { name: true, baseUnit: true, unitsPerCarton: true, priceMode: true, sellingPrice: true },
            },
          },
          orderBy: { sku: 'asc' },
        });
        const rows = variants.map((v) => {
          const source = lines.get(v.id) ?? [];
          const history = changes.get(v.id) ?? [];
          const opening = history.find((r) => !r.lineId)?.amount.toString() ?? null;
          const ledger = balances.get(v.id) ?? [];
          const weeks = calculateWeeks(today.week, opening, ledger, source);
          const current = weeks[weeks.length - 1];
          const bySite = new Map<string, number>();
          for (const m of ledger) bySite.set(m.locationId, (bySite.get(m.locationId) ?? 0) + m.delta);
          const sites = locations.map((l) => ({ id: l.id, name: l.name, units: bySite.get(l.id) ?? 0 }));
          const units = sites.reduce((total, l) => total + l.units, 0);
          const detail = !!variantId && admin;
          return {
            id: v.id,
            sku: v.sku,
            name: v.product.name,
            unit: v.product.baseUnit,
            size: v.product.unitsPerCarton,
            selling: resolvePrice(v.product, current.average),
            manual: v.product.priceMode === 'MANUAL',
            units,
            sites,
            average: current.average,
            previous: weeks.at(-2)?.average ?? null,
            ...(admin && {
              latest: source.at(-1)?.price ?? null,
              opening,
              needsOpening:
                current.average == null &&
                opening === null &&
                weeks.some((w) => w.opening > 0 && w.openingPrice === null),
            }),
            ...(admin && (detail || preview === '1') && { current }),
            ...(detail && { weeks, receipts: source, history }),
          };
        });
        return {
          data: {
            companyId,
            costStart,
            currency,
            weekDay: costWeekDay,
            week: today.week,
            rows,
            ...(admin && variantId && { calendarHistory: revisions.filter((r) => !r.variantId) }),
          },
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 20000 },
    );
  }
}
