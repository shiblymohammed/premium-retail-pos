import { Type } from 'class-transformer';
import { ArrayNotEmpty, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export class StartAudit {
  @IsArray() @ArrayNotEmpty() @ArrayUnique() @IsUUID('all', { each: true }) locationIds!: string[];
  @IsBoolean() pauseSales!: boolean;
  @IsBoolean() pauseMovements!: boolean;
}

class Count {
  @IsUUID() id!: string;
  @IsInt() @Min(0) @Max(2147483647) quantity!: number;
  @IsString() @MaxLength(500) reason!: string;
}
export class Counts {
  @IsArray() @ArrayNotEmpty() @ArrayUnique((item: Count) => item?.id)
  @ValidateNested({ each: true }) @Type(() => Count) items!: Count[];
}
export class Review {
  @IsIn(['approve','abort','recount']) action!: 'approve' | 'abort' | 'recount';
  @IsString() @MaxLength(500) reason!: string;
  @IsArray() @ArrayUnique() @IsUUID('all', { each: true }) adjustIds!: string[];
  @IsString() version!: string;
}
export class Suggestion {
  @IsUUID() excessId!: string;
  @IsUUID() missingId!: string;
}
