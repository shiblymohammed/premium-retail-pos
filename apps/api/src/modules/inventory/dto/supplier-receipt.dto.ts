import { Type } from 'class-transformer';
import { Matches, ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export class SupplierReceiptLineDto {
  @IsOptional() @Matches(/^\d{1,10}(?:\.\d{1,2})?$/)
  unitCost?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  variantId: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  cartons?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  looseBaseUnits?: number;
}

export class SupplierReceiptDto {
  @IsOptional() @Matches(/^\d{1,10}(?:\.\d{1,2})?$/)
  amountPaid?: string;

  @IsOptional() @IsString() @MaxLength(120)
  paymentReference?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  purchaseOrderId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  locationId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  receiptNumber: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  supplierName: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => SupplierReceiptLineDto)
  lines: SupplierReceiptLineDto[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}
