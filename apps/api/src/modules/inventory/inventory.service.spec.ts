import { ConflictException, InternalServerErrorException } from '@nestjs/common';
import { MovementType, StockState } from '@prisma/client';
import { InventoryService } from './inventory.service';

describe('InventoryService ledger balances', () => {
  const row = {
    variantId: 'variant-id',
    sku: 'SKU-1',
    variantName: 'Default',
    productId: 'product-id',
    productName: 'Tea',
    baseUnit: 'packet',
    unitsPerCarton: 10,
    locationId: 'location-id',
    locationName: 'Store',
    stockState: StockState.AVAILABLE,
  };

  it('returns balances from aggregated ledger rows, including negative quantities', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([
      { ...row, quantityBaseUnits: -27n },
      { ...row, stockState: StockState.IN_TRANSIT, quantityBaseUnits: 0n },
    ]) };
    const service = new InventoryService(prisma as any);

    const balances = await service.getBalances({ locationId: 'location-id' });

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(balances).toEqual([
      {
        ...row,
        quantityBaseUnits: -27,
        formattedQuantity: '-2.7 cartons · -27 packets',
        negativeAvailable: true,
        warning: 'WARNING: Available stock is below zero. Confirm the physical stock before proceeding.',
      },
      {
        ...row,
        stockState: StockState.IN_TRANSIT,
        quantityBaseUnits: 0,
        formattedQuantity: '0 cartons · 0 packets',
      },
    ]);
  });

  it('rejects ledger totals outside the safe integer range', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([{ ...row, quantityBaseUnits: BigInt(Number.MAX_SAFE_INTEGER) + 1n }]) };
    const service = new InventoryService(prisma as any);

    await expect(service.getBalances({ locationId: 'location-id' }))
      .rejects.toBeInstanceOf(InternalServerErrorException);
  });

  it('serializes a stock movement on the location row and retains negative-stock warnings for non-sale adjustments', async () => {
    const tx = {
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ id: 'location-id', isActive: true, isAuditLocked: false }])
        .mockResolvedValueOnce([{ id: 'variant-id' }])
        .mockResolvedValueOnce([{ quantityBaseUnits: 1n }]),
      variant: { findFirst: jest.fn().mockResolvedValue({ product: { baseUnit: 'packet', unitsPerCarton: 10 } }) },
      inventoryMovement: { create: jest.fn().mockResolvedValue({ id: 'movement-id' }) },
    };
    const service = new InventoryService({} as any);

    const result = await service.recordMovement(tx as any, {
      locationId: 'location-id',
      variantId: 'variant-id',
      actorId: 'user-id',
      type: MovementType.STOCK_ADJUSTMENT,
      stockState: StockState.AVAILABLE,
      quantityBaseUnits: -3,
    });

    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    expect(String(tx.$queryRaw.mock.calls[0][0].sql)).toContain('FOR UPDATE');
    expect(tx.inventoryMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ quantityBaseUnits: -3, type: MovementType.STOCK_ADJUSTMENT }),
    });
    expect(result).toEqual(expect.objectContaining({
      balanceBaseUnits: -2,
      formattedBalance: "-0.2 cartons · -2 packets",
      negativeAvailable: true,
      type: MovementType.STOCK_ADJUSTMENT,
      actorId: 'user-id',
      warning: expect.stringContaining('WARNING:'),
    }));
  });

  it('rejects a sale that would overdraw stock after locking the location', async () => {
    const tx = {
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ id: 'location-id', isActive: true, isAuditLocked: false }])
        .mockResolvedValueOnce([{ id: 'variant-id' }])
        .mockResolvedValueOnce([{ quantityBaseUnits: 1n }]),
      variant: { findFirst: jest.fn().mockResolvedValue({ sku: 'TEST', product: { baseUnit: 'packet' } }) },
      inventoryMovement: { create: jest.fn() },
    };
    const service = new InventoryService({} as any);
    await expect(service.recordMovement(tx as any, {
      locationId: 'location-id', variantId: 'variant-id', actorId: 'user-id',
      type: MovementType.SALE, stockState: StockState.AVAILABLE, quantityBaseUnits: -2,
    })).rejects.toThrow('Insufficient stock for TEST');
    expect(tx.inventoryMovement.create).not.toHaveBeenCalled();
  });

  it.each([
    [MovementType.SALE, true, false],
    [MovementType.SUPPLIER_RECEIPT, false, true],
    [MovementType.RETURN_INWARD, false, true],
    [MovementType.TRANSFER_DISPATCH, false, true],
  ] as const)('respects the appropriate audit pause for %s', async (type, auditSalesPaused, isAuditLocked) => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'location-id', isActive: true, isAuditLocked, auditSalesPaused }]),
      inventoryMovement: { create: jest.fn() },
    };
    const service = new InventoryService({} as any);

    await expect(service.recordMovement(tx as any, {
      locationId: 'location-id', variantId: 'variant-id', actorId: 'user-id',
      type, stockState: StockState.AVAILABLE, quantityBaseUnits: type === MovementType.SALE ? -1 : 10,
    })).rejects.toBeInstanceOf(ConflictException);

    expect(tx.inventoryMovement.create).not.toHaveBeenCalled();
  });

  it('converts full cartons and loose packets and links confirmed receipts to their receiver', async () => {
    const variant = {
      id: 'variant-id',
      product: { baseUnit: 'packet', unitsPerCarton: 10 },
    };
    const tx = {
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ id: 'location-id', isActive: true, isAuditLocked: false }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 'location-id', isActive: true, isAuditLocked: false }])
        .mockResolvedValueOnce([{ id: 'variant-id' }])
        .mockResolvedValueOnce([{ quantityBaseUnits: 0n }]),
      variant: {
        findMany: jest.fn().mockResolvedValue([variant]),
        findFirst: jest.fn().mockResolvedValue(variant),
      },
      location:{findUniqueOrThrow:jest.fn().mockResolvedValue({company:{currency:'USD'}})},
      purchaseOrder:{create:jest.fn().mockResolvedValue({id:'instant'})},
      supplierReceipt: {
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({
          id: 'receipt-id',
          ...data,
          lines: [{ variantId: 'variant-id', cartons: 2, looseBaseUnits: 3, quantityBaseUnits: 23 }],
        })),
      },
      inventoryMovement: { create: jest.fn().mockResolvedValue({ id: 'movement-id' }) },
    };
    const prisma = {
      supplierReceipt: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
    };
    const service = new InventoryService(prisma as any);

    const receipt = await service.receiveSupplierStock({
      locationId: 'location-id',
      receiptNumber: 'SUP-100',
      supplierName: 'Supplier Ltd',
      lines: [{ variantId: 'variant-id', cartons: 2, looseBaseUnits: 3, unitCost: '10.50' }],
    }, { userId: 'receiver-id' }, 'idempotency-100');

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.supplierReceipt.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        receivedByUserId: 'receiver-id',
        lines: { create: [expect.objectContaining({ directCost: "10.50", quantityBaseUnits: 23, unitsPerCarton: 10 })] },
      }),
    }));
    expect(tx.inventoryMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'receiver-id',
        type: MovementType.SUPPLIER_RECEIPT,
        quantityBaseUnits: 23,
        referenceType: 'supplier_receipt',
        referenceId: 'receipt-id',
      }),
    });
    expect(receipt.replayed).toBe(false);
  });
});
