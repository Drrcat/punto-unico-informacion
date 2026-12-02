import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDate, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Recortar } from '../../common/util/dto';

export const ORIGENES = ['MAPA', 'BUSCADOR'] as const;
export type Origen = (typeof ORIGENES)[number];

/**
 * Sala elegida en el tótem. Se identifica por su id o, como la conoce el mapa, por los elementos del plano que la
 * forman y el número de piso (el mapa funciona también sin conexión y no siempre tiene el id).
 */
export class RegistrarSeleccionDto {
  /** MAPA: la persona tocó la sala en el plano. BUSCADOR: la encontró escribiendo su nombre o código. */
  @IsIn(ORIGENES)
  origen!: Origen;

  @IsOptional()
  @IsInt()
  @Min(1)
  espacioId?: number;

  /** Ids de los elementos del plano que forman la sala (p. ej. ["P2-T1-S03"]). */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  svgElementIds?: string[];

  /** Número del piso donde está la sala (se usa con `svgElementIds`). */
  @IsOptional()
  @IsInt()
  @Min(-5)
  @Max(200)
  piso?: number;

  /** Texto que se escribió en el buscador. Solo con origen BUSCADOR. */
  @IsOptional()
  @IsString()
  @Recortar()
  @MaxLength(100)
  termino?: string | null;
}

/** Período a consultar. Sin `desde` se toman los últimos 30 días; sin `hasta`, hasta ahora. */
export class RangoEstadisticasDto {
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  desde?: Date;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  hasta?: Date;
}
