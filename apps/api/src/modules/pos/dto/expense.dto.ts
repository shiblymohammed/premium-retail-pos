import { IsUUID, IsString, Matches, IsIn, IsNumber, IsOptional, MaxLength, Min, Max } from 'class-validator';

export class ExpenseDto {
  @IsUUID() id: string;
  @IsUUID() drawerId: string;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(9999999999.99) amount: number;
  @IsIn(['Stationery', 'Cleaning', 'Transportation', 'Maintenance', 'Food', 'Other']) category: string;
  @IsString() @Matches(/\S/) @MaxLength(300) description: string;
  @IsOptional() @IsString() @MaxLength(80) receipt?: string;
}
export class VoidExpenseDto {
  @IsUUID() id: string;
  @IsString() @Matches(/\S/) @MaxLength(300) reason: string;
}
