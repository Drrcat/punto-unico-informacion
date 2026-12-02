import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ErrorNegocio, noEncontrado } from '../../common/filtros/errores';
import { PrismaService } from '../../common/prisma/prisma.service';
import { ENTORNO, Entorno } from '../../config/entorno';
import { Origen, RegistrarSeleccionDto } from './estadisticas.dto';

/** Los días se cuentan con la hora local de la sede. */
export const ZONA_HORARIA = 'America/Santiago';
const DIA_MS = 86_400_000;
const DIAS_POR_DEFECTO = 30;
/** Más allá de este período la serie diaria trae solo los días con selecciones (sin rellenar con ceros). */
const MAX_DIAS_RELLENO = 400;

export interface ConteoDia {
  fecha: string;
  mapa: number;
  buscador: number;
  total: number;
}

const fechaLocal = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA_HORARIA, year: 'numeric', month: '2-digit', day: '2-digit' });

/** Días (AAAA-MM-DD, hora de la sede) entre dos instantes, ambos incluidos. */
export function diasEntre(desde: Date, hasta: Date): string[] {
  const dias = new Set<string>();
  for (let t = desde.getTime(); t <= hasta.getTime(); t += DIA_MS / 2) dias.add(fechaLocal.format(new Date(t)));
  dias.add(fechaLocal.format(hasta));
  return [...dias].sort();
}

/**
 * Cuántas veces se eligió cada sala en el tótem, con un clic en el mapa o con el buscador. Se apoya en
 * `registro_consulta`: solo cuentan las filas con `origen` (las búsquedas que se registran mientras se escribe no).
 */
@Injectable()
export class EstadisticasService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENTORNO) private readonly entorno: Entorno,
  ) {}

  async registrarSeleccion(d: RegistrarSeleccionDto): Promise<void> {
    let espacioId: number | undefined;
    if (d.espacioId) {
      espacioId = (await this.prisma.espacio.findFirst({ where: { id: d.espacioId, activo: true }, select: { id: true } }))?.id;
    } else if (d.svgElementIds?.length && d.piso !== undefined) {
      espacioId = (
        await this.prisma.espacio.findFirst({
          where: { activo: true, svg_element_id: { in: d.svgElementIds }, piso: { numero: d.piso } },
          orderBy: { id: 'asc' },
          select: { id: true },
        })
      )?.id;
    } else {
      throw new ErrorNegocio(HttpStatus.BAD_REQUEST, 'VALIDACION', 'Indica espacioId, o svgElementIds junto con piso.');
    }
    if (!espacioId) throw noEncontrado('SALA_NO_ENCONTRADA', 'No hay una sala activa con esos datos.');

    await this.prisma.registro_consulta.create({
      data: {
        totem_id: this.entorno.totemId,
        tipo: 'SALA',
        origen: d.origen,
        termino: d.origen === 'BUSCADOR' && d.termino ? d.termino.slice(0, 200) : null,
        hubo_resultado: true,
        espacio_id: espacioId,
      },
    });
  }

  /** Totales del período, ranking de salas y serie por día. */
  async resumen(rango: { desde?: Date; hasta?: Date }) {
    const { desde, hasta } = this.periodo(rango);
    const where = this.filtro(desde, hasta);

    const grupos = await this.prisma.registro_consulta.groupBy({
      by: ['espacio_id', 'origen'],
      where,
      _count: { _all: true },
      _max: { creado_en: true },
    });
    const porSala = new Map<number, { mapa: number; buscador: number; ultima: Date | null }>();
    for (const g of grupos) {
      const id = g.espacio_id as number;
      const s = porSala.get(id) ?? { mapa: 0, buscador: 0, ultima: null };
      if (g.origen === 'MAPA') s.mapa += g._count._all;
      else s.buscador += g._count._all;
      const max = g._max.creado_en;
      if (max && (!s.ultima || max > s.ultima)) s.ultima = max;
      porSala.set(id, s);
    }

    const espacios = await this.prisma.espacio.findMany({
      where: { id: { in: [...porSala.keys()] } },
      include: { piso: true, tipo_espacio: true },
    });
    const salas = espacios
      .map((e) => {
        const s = porSala.get(e.id) as { mapa: number; buscador: number; ultima: Date | null };
        return {
          espacioId: e.id,
          codigo: e.codigo,
          nombre: e.nombre,
          piso: e.piso.numero,
          tipo: e.tipo_espacio.nombre,
          activo: e.activo,
          mapa: s.mapa,
          buscador: s.buscador,
          total: s.mapa + s.buscador,
          ultima: s.ultima,
        };
      })
      .sort((a, b) => b.total - a.total || a.codigo.localeCompare(b.codigo, 'es'));

    const mapa = salas.reduce((n, s) => n + s.mapa, 0);
    const buscador = salas.reduce((n, s) => n + s.buscador, 0);
    return {
      desde,
      hasta,
      zonaHoraria: ZONA_HORARIA,
      total: mapa + buscador,
      mapa,
      buscador,
      salasDistintas: salas.length,
      salas,
      porDia: await this.porDia(desde, hasta),
    };
  }

  /** Detalle de una sala: totales, serie por día y lo que más se escribió para encontrarla. */
  async sala(espacioId: number, rango: { desde?: Date; hasta?: Date }) {
    const e = await this.prisma.espacio.findUnique({ where: { id: espacioId }, include: { piso: true, tipo_espacio: true } });
    if (!e) throw noEncontrado('SALA_NO_ENCONTRADA', 'La sala no existe.');
    const { desde, hasta } = this.periodo(rango);
    const where = { ...this.filtro(desde, hasta), espacio_id: espacioId };

    const [porOrigen, terminos, porDia] = await Promise.all([
      this.prisma.registro_consulta.groupBy({ by: ['origen'], where, _count: { _all: true } }),
      this.prisma.registro_consulta.groupBy({
        by: ['termino'],
        where: { ...where, origen: 'BUSCADOR', termino: { not: null } },
        _count: { _all: true },
        orderBy: { _count: { termino: 'desc' } },
        take: 10,
      }),
      this.porDia(desde, hasta, espacioId),
    ]);
    const cuenta = (o: Origen) => porOrigen.find((g) => g.origen === o)?._count._all ?? 0;
    return {
      sala: { espacioId: e.id, codigo: e.codigo, nombre: e.nombre, piso: e.piso.numero, tipo: e.tipo_espacio.nombre, activo: e.activo },
      desde,
      hasta,
      zonaHoraria: ZONA_HORARIA,
      mapa: cuenta('MAPA'),
      buscador: cuenta('BUSCADOR'),
      total: cuenta('MAPA') + cuenta('BUSCADOR'),
      terminos: terminos.map((t) => ({ termino: t.termino as string, veces: t._count._all })),
      porDia,
    };
  }

  private periodo(r: { desde?: Date; hasta?: Date }) {
    const hasta = r.hasta ?? new Date();
    const desde = r.desde ?? new Date(hasta.getTime() - (DIAS_POR_DEFECTO - 1) * DIA_MS);
    if (desde > hasta) throw new ErrorNegocio(HttpStatus.BAD_REQUEST, 'VALIDACION', '"desde" debe ser anterior a "hasta".');
    return { desde, hasta };
  }

  private filtro(desde: Date, hasta: Date): Prisma.registro_consultaWhereInput {
    return { tipo: 'SALA', origen: { not: null }, espacio_id: { not: null }, creado_en: { gte: desde, lte: hasta } };
  }

  /** Selecciones por día (hora de la sede), con ceros en los días sin uso. */
  private async porDia(desde: Date, hasta: Date, espacioId?: number): Promise<ConteoDia[]> {
    // `creado_en` se guarda en UTC sin zona: se pasa a la hora de la sede antes de cortar por día.
    const filas = await this.prisma.$queryRaw<{ fecha: string; origen: Origen; n: number }[]>`
      SELECT to_char(("creado_en" AT TIME ZONE 'UTC') AT TIME ZONE ${ZONA_HORARIA}, 'YYYY-MM-DD') AS fecha,
             "origen"::text AS origen, COUNT(*)::int AS n
      FROM "registro_consulta"
      WHERE "tipo" = 'SALA' AND "origen" IS NOT NULL AND "espacio_id" IS NOT NULL
        AND "creado_en" >= (${desde.toISOString()}::timestamptz AT TIME ZONE 'UTC')
        AND "creado_en" <= (${hasta.toISOString()}::timestamptz AT TIME ZONE 'UTC')
        ${espacioId ? Prisma.sql`AND "espacio_id" = ${espacioId}` : Prisma.empty}
      GROUP BY 1, 2
      ORDER BY 1`;

    const dias = new Map<string, ConteoDia>();
    if ((hasta.getTime() - desde.getTime()) / DIA_MS <= MAX_DIAS_RELLENO) {
      for (const fecha of diasEntre(desde, hasta)) dias.set(fecha, { fecha, mapa: 0, buscador: 0, total: 0 });
    }
    for (const f of filas) {
      const d = dias.get(f.fecha) ?? { fecha: f.fecha, mapa: 0, buscador: 0, total: 0 };
      if (f.origen === 'MAPA') d.mapa += f.n;
      else d.buscador += f.n;
      d.total += f.n;
      dias.set(f.fecha, d);
    }
    return [...dias.values()].sort((a, b) => a.fecha.localeCompare(b.fecha));
  }
}
