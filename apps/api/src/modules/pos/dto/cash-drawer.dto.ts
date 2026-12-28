import { Type, Transform } from 'class-transformer';
import { IsOptional, IsArray, IsInt, IsBoolean, ArrayMinSize, ArrayMaxSize, ArrayUnique, ValidateNested, IsNumber, IsString, Max, Min } from 'class-validator';

export class OpenCashDrawerDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9999999999.99)
  openingCash: number;
}

class CashCount {
  @IsInt() @Min(1) @Max(100000000) denomination: number;
  @IsInt() @Min(0) @Max(100000000) count: number;
}

export class CloseCashDrawerDto {
  @IsString()
  id: string;

  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40)
  @ValidateNested({ each: true }) @Type(() => CashCount)
  counts: CashCount[];

  @Transform(({obj,key}) => obj[key]) @IsBoolean() openingCashPlaced: true | false;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-9999999999.99)
  @Max(9999999999.99)
  countedCard: number;

  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(999999999999.99)
  systemAmount?: number;

  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(999999999999.99)
  checkoutSystemAmount?: number;

  @IsOptional() @IsNumber({maxDecimalPlaces:2}) @Min(0)
  expenseTotal?: number;
}

export class DrawerSettingsDto {
  @IsString() locationId: string;
  @Transform(({obj,key}) => obj[key]) @IsBoolean() notifyDrawerManager: true | false;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @ArrayUnique()
  @IsInt({ each: true }) @Min(1, { each: true }) @Max(100000000, { each: true })
  drawerDenominations: number[];
}

export class BulkDrawerSettingsDto {
  @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsString({ each: true })
  locationIds: string[];

  @IsOptional() @Transform(({obj,key}) => obj[key]) @IsBoolean()
  notifyDrawerManager?: true | false;

  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @ArrayUnique()
  @IsInt({ each: true }) @Min(1, { each: true }) @Max(100000000, { each: true })
  drawerDenominations?: number[];
}
