import { stockQuantity } from '@/lib/stock-quantity';
import type { TableData } from './report-ui';

export const EXTRA_REPORTS = {
  ledger: 'movement-ledger',
  lowStock: 'low-stock',
  productPerformance: 'product-performance',
  transferDiscrepancies: 'transfer-discrepancies',
  auditVariances: 'audit-variances',
  priceChanges: 'price-changes',
  cancellations: 'cancellations',
  itemDeletions: 'item-deletions',
} as const;

type DataRow = Record<string, unknown>;

function object(value: unknown): DataRow {
  return value && typeof value === 'object' ? value as DataRow : {};
}

function records(value: unknown): DataRow[] {
  return Array.isArray(value) ? value.map(object) : [];
}

function cell(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function at(value: unknown, ...keys: string[]) {
  return cell(keys.reduce<unknown>((current, key) => object(current)[key], value));
}

function route(row: unknown) {
  return `${at(row, 'sourceLocation', 'name')} → ${at(row, 'destLocation', 'name')}`;
}

function table(title: string, headers: string[], rows: string[][], description = `${rows.length} records`): TableData {
  return { title, headers, rows, description };
}

export function toReportTable(report: keyof typeof EXTRA_REPORTS, raw: unknown, timezone = 'UTC'): TableData {
  const list = records(raw);
  switch (report) {
    case 'ledger':
      return table('Movement ledger', [`Date (${timezone})`, 'Movement', 'Location', 'Product', 'SKU', 'Quantity', 'Stock state', 'Route', 'Reference', 'Actor'],
        list.map((item) => [
          item.createdAt ? new Date(String(item.createdAt)).toLocaleString('en', { timeZone: timezone, timeZoneName: 'short' }) : '—', cell(item.type), at(item, 'location', 'name'),
          at(item, 'variant', 'product', 'name'), at(item, 'variant', 'sku'),
          cell(item.formattedQuantity ?? `${cell(item.quantityBaseUnits)} ${at(item, 'variant', 'product', 'baseUnit')}${Math.abs(Number(item.quantityBaseUnits)) === 1 ? '' : 's'}`),
          cell(item.stockState), item.transferRoute ? route(item.transferRoute) : '—',
          `${cell(item.referenceType)} · ${cell(item.documentNumber ?? item.referenceId)}`, at(item, 'actor', 'email'),
        ]));
    case 'lowStock': {
      const lowStock = records(object(raw).lowStock);
      const requests = records(object(raw).replenishments);
      const stockRows = lowStock.map((item) => [
        'Low stock', cell(item.locationName), cell(item.productName), cell(item.sku),
        stockQuantity(Number(item.available),cell(item.baseUnit),Number(item.unitsPerCarton)), stockQuantity(Number(item.reorderLevelBase), cell(item.baseUnit), Number(item.unitsPerCarton)), '—',
      ]);
      const requestRows = requests.flatMap((request) => records(request.lines).map((line) => [
        'Replenishment', route(request), at(line, 'variant', 'product', 'name'),
        `${at(line, 'variant', 'sku')} · ${cell(request.requestNumber)}`, stockQuantity(Number(line.availableQtyBase),cell(line.baseUnitSnapshot),Number(line.unitsPerCarton)),
        cell(request.status), stockQuantity(Number(line.managerApprovedQtyBase ?? line.systemSuggestedQtyBase), cell(line.baseUnitSnapshot), Number(line.unitsPerCarton)),
      ]));
      return table('Low stock & replenishment', ['Type', 'Location / route', 'Product', 'SKU / request', 'Available', 'Reorder / status', 'Suggested quantity'],
        [...stockRows, ...requestRows], `${lowStock.length} stock alerts · ${requests.length} replenishment requests`);
    }
    case 'productPerformance':
      return table('Product performance', ['Product', 'Variant', 'SKU', 'Base unit', 'Net units sold', 'Net sales', 'Available now'],
        list.map((item) => [cell(item.product), cell(item.variant), cell(item.sku), cell(item.baseUnit), cell(item.sold), cell(item.netSales), stockQuantity(Number(item.available),cell(item.baseUnit),Number(item.unitsPerCarton))]));
    case 'transferDiscrepancies': {
      const formatter = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone });
      return {
        ...table('Transfer discrepancies', ['Transfer', `Received (${timezone})`, 'Route', 'SKU', 'Short', 'Damaged', 'Excess', 'Receipt note'],
          list.map((item) => [
            cell(item.transferNumber), item.receivedAt ? formatter.format(new Date(String(item.receivedAt))) : '—',
            `${cell(item.sourceName)} → ${cell(item.destinationName)}`,
            cell(item.sku), cell(item.short), cell(item.damaged), cell(item.excess), cell(item.note),
          ]), `Date range uses the company time zone (${timezone}). Quantities are in base units.`),
        csvColumn: { header: 'Received (UTC)', values: list.map((item) => cell(item.receivedAt)) },
      };
    }
    case 'auditVariances':
      return table('Stock audit variances', ['Audit', 'Location', 'Status', 'Product', 'SKU', 'Expected', 'First count', 'Recounted', 'Approved', 'Variance', 'Recount status'],
        list.map((item) => [
          at(item, 'auditSession', 'id'), at(item, 'auditSession', 'location', 'name'), at(item, 'auditSession', 'status'),
          at(item, 'variant', 'product', 'name'), at(item, 'variant', 'sku'), cell(item.expectedQtyBase),
          cell(item.countedQtyBase), cell(item.recountQtyBase), cell(item.approvedQtyBase), cell(item.varianceBase),
          item.recountedAt || item.recountQtyBase != null ? 'Completed' : item.requiresRecount ? 'Required' : 'No recount',
        ]));
    case 'priceChanges':
      return table('Price change history', ['Date', 'Product', 'Field', 'Old value', 'New value', 'Reason', 'Changed by'],
        list.map((item) => [
          cell(item.createdAt), at(item, 'product', 'name'), cell(item.fieldChanged), cell(item.oldValue),
          cell(item.newValue), cell(item.reason), at(item, 'changedBy', 'email'),
        ]));
    case 'cancellations':
      return table('Cancelled sales', ['Invoice', 'Location', 'Cancelled at', 'Reason', 'Net total', 'Refunds'],
        list.map((item) => [
          cell(item.invoiceNumber), at(item, 'location', 'name'), cell(item.cancelledAt), cell(item.cancellationReason),
          cell(item.netTotal), cell(records(item.refunds).length),
        ]));
    case 'itemDeletions':
      return table('Item deactivation audit', ['Date', 'Product', 'Actor', 'Action', 'Reason'],
        list.map((item) => [cell(item.createdAt), cell(item.productName), at(item, 'actor', 'email'), cell(item.action), cell(item.reason)]));
  }
}
