import { PERMISOS } from '../../src/common/auth/permisos';
import { crearAdmin, crearApp, Contexto } from '../soporte/app';
import { Base, sembrar, vaciar } from '../soporte/fixtures';

describe('Estadísticas de salas', () => {
  let c: Contexto;
  let b: Base;
  let token: string;

  beforeAll(async () => {
    c = await crearApp();
    await vaciar(c.prisma);
    b = await sembrar(c.prisma);
    token = (await crearAdmin(c.prisma, [PERMISOS.ESTADISTICA_VER])).token;
  });
  beforeEach(() => c.prisma.registro_consulta.deleteMany());
  afterAll(() => c.cerrar());

  const seleccionar = (cuerpo: object) => c.http().post('/api/estadisticas/selecciones').send(cuerpo);
  const resumen = (q = '') => c.http().get(`/api/estadisticas/salas${q}`).set('Authorization', `Bearer ${token}`);

  describe('registro desde el tótem', () => {
    it('un clic en el mapa suma una selección, identificando la sala por el plano y el piso', async () => {
      await seleccionar({ origen: 'MAPA', svgElementIds: ['P2-LC07'], piso: 2 }).expect(204);
      expect(await c.prisma.registro_consulta.findMany()).toEqual([
        expect.objectContaining({ tipo: 'SALA', origen: 'MAPA', espacio_id: b.lab, termino: null, hubo_resultado: true, totem_id: 1 }),
      ]);
    });

    it('el buscador guarda también el texto escrito', async () => {
      await seleccionar({ origen: 'BUSCADOR', espacioId: b.lab, termino: '  lc-07 ' }).expect(204);
      expect(await c.prisma.registro_consulta.findFirst()).toMatchObject({ origen: 'BUSCADOR', espacio_id: b.lab, termino: 'lc-07' });
    });

    it('una sala formada por varias piezas se reconoce por cualquiera de ellas', async () => {
      await seleccionar({ origen: 'MAPA', svgElementIds: ['P1-S01-b', 'P1-S01'], piso: 1 }).expect(204);
      expect(await c.prisma.registro_consulta.findFirst()).toMatchObject({ espacio_id: b.s01 });
    });

    it('rechaza salas que no existen, inactivas, del piso equivocado u orígenes desconocidos', async () => {
      await seleccionar({ origen: 'MAPA', svgElementIds: ['NO-EXISTE'], piso: 1 }).expect(404);
      await seleccionar({ origen: 'MAPA', svgElementIds: ['P2-LC07'], piso: 1 }).expect(404);
      const inactiva = await c.prisma.espacio.findFirstOrThrow({ where: { codigo: 'S99' } });
      await seleccionar({ origen: 'MAPA', espacioId: inactiva.id }).expect(404);
      await seleccionar({ origen: 'TECLADO', espacioId: b.lab }).expect(400);
      await seleccionar({ origen: 'MAPA' }).expect(400);
      expect(await c.prisma.registro_consulta.count()).toBe(0);
    });

    it('las búsquedas mientras se escribe no cuentan como selección', async () => {
      await c.http().get('/api/salas?q=lc').expect(200);
      expect(await c.prisma.registro_consulta.count()).toBe(1);
      expect((await resumen().expect(200)).body).toMatchObject({ total: 0, salas: [] });
    });
  });

  describe('panel', () => {
    it('exige sesión y el permiso estadistica.ver', async () => {
      await c.http().get('/api/estadisticas/salas').expect(401);
      const sinPermiso = (await crearAdmin(c.prisma, [PERMISOS.SALA_EDITAR])).token;
      await c.http().get('/api/estadisticas/salas').set('Authorization', `Bearer ${sinPermiso}`).expect(403);
    });

    it('ordena las salas por total y separa mapa y buscador', async () => {
      for (let i = 0; i < 3; i++) await seleccionar({ origen: 'MAPA', espacioId: b.lab }).expect(204);
      await seleccionar({ origen: 'BUSCADOR', espacioId: b.lab, termino: 'laboratorio' }).expect(204);
      await seleccionar({ origen: 'BUSCADOR', espacioId: b.s01, termino: 's01' }).expect(204);

      const r = (await resumen().expect(200)).body;
      expect(r).toMatchObject({ total: 5, mapa: 3, buscador: 2, salasDistintas: 2, zonaHoraria: 'America/Santiago' });
      expect(r.salas.map((s: { codigo: string; mapa: number; buscador: number; total: number; piso: number }) => [s.codigo, s.piso, s.mapa, s.buscador, s.total])).toEqual([
        ['LC-07', 2, 3, 1, 4],
        ['S01', 1, 0, 1, 1],
      ]);
      expect(r.porDia).toHaveLength(30);
      expect(r.porDia.reduce((n: number, d: { total: number }) => n + d.total, 0)).toBe(5);
      expect(r.porDia.at(-1)).toMatchObject({ mapa: 3, buscador: 2, total: 5 });
    });

    it('filtra por período', async () => {
      await seleccionar({ origen: 'MAPA', espacioId: b.lab }).expect(204);
      const antigua = await c.prisma.registro_consulta.create({ data: { totem_id: 1, tipo: 'SALA', origen: 'MAPA', hubo_resultado: true, espacio_id: b.s02 } });
      await c.prisma.registro_consulta.update({ where: { id: antigua.id }, data: { creado_en: new Date(Date.now() - 60 * 86_400_000) } });

      expect((await resumen().expect(200)).body).toMatchObject({ total: 1, salasDistintas: 1 });
      const desde = new Date(Date.now() - 90 * 86_400_000).toISOString();
      const todo = (await resumen(`?desde=${encodeURIComponent(desde)}`).expect(200)).body;
      expect(todo).toMatchObject({ total: 2, salasDistintas: 2 });
      expect(todo.porDia.length).toBeGreaterThanOrEqual(90);
      await resumen('?desde=2026-02-01&hasta=2026-01-01').expect(400);
    });

    it('el detalle de una sala trae la serie por día y los textos con que la buscaron', async () => {
      await seleccionar({ origen: 'MAPA', espacioId: b.lab }).expect(204);
      await seleccionar({ origen: 'BUSCADOR', espacioId: b.lab, termino: 'lab' }).expect(204);
      await seleccionar({ origen: 'BUSCADOR', espacioId: b.lab, termino: 'lab' }).expect(204);
      await seleccionar({ origen: 'BUSCADOR', espacioId: b.lab, termino: 'LC-07' }).expect(204);
      await seleccionar({ origen: 'MAPA', espacioId: b.s01 }).expect(204);

      const r = (await c.http().get(`/api/estadisticas/salas/${b.lab}`).set('Authorization', `Bearer ${token}`).expect(200)).body;
      expect(r).toMatchObject({ sala: { espacioId: b.lab, codigo: 'LC-07', piso: 2 }, mapa: 1, buscador: 3, total: 4 });
      expect(r.terminos).toEqual([{ termino: 'lab', veces: 2 }, { termino: 'LC-07', veces: 1 }]);
      expect(r.porDia.at(-1)).toMatchObject({ total: 4 });
      await c.http().get('/api/estadisticas/salas/999999').set('Authorization', `Bearer ${token}`).expect(404);
    });
  });
});
