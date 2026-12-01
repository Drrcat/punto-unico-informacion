import { writeFile } from 'node:fs/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENTORNO, Entorno } from '../../config/entorno';
import { ErrorServicioExterno } from '../errores';
import { ConectorEnrolamiento, DatosEnrolamiento } from './conector-enrolamiento';

/**
 * Selectores de la plataforma Click Visitas (https://duoc.clickvisitas.cl).
 *
 * El flujo es: iniciar sesión, buscar a la persona por su correo en Usuarios, abrir "Editar Usuario" (con el lápiz de OPCIONES
 * o un clic sobre su ID), cargar la fotografía en "Avatar" y pulsar "Actualizar Usuario". La plataforma responde con una
 * ventana de alerta del navegador. Exige RUT, celular, empresa y perfil, que este sistema no conoce; por eso solo
 * se actualiza la foto de personas que ya existen en Click Visitas.
 *
 * Si la plataforma cambia sus pantallas, basta con ajustar estos valores (se pueden obtener con
 * `npx playwright codegen https://duoc.clickvisitas.cl/public/index.php`). Un valor que empiece con
 * "__CONFIRMAR__" es un marcador: mientras quede alguno, el conector se niega a ejecutarse y lo informa.
 */
export const SELECTORES = {
  /** Ruta, relativa a ENROLAMIENTO_URL, de la pantalla de inicio de sesión. */
  rutaLogin: '/public/index.php',
  campoUsuario: 'input[placeholder="<nombre@dominio>"]',
  campoClave: 'input[type="password"]',
  botonIngresar: 'button:has-text("Acceder"), input[type="submit"][value="Acceder"]',
  /** Elemento que solo existe con la sesión iniciada. */
  sesionIniciada: 'text=Mi Perfil',
  /** Listado de usuarios de la instalación. */
  rutaListado: '/public/users_listado',
  campoBuscar: 'input[type="search"]',
  /** Celda de la fila que, al hacer clic, abre "Editar Usuario" (el número de ID). */
  celdaEditar: 'td:first-child',
  ventanaEditar: 'text=Editar Usuario',
  campoFoto: '.modal input[type="file"]',
  /** Lista "Instalación(es)" del editor: la plataforma exige al menos una seleccionada. */
  listaInstalaciones: '.modal select[multiple]',
  botonGuardar: 'button:has-text("Actualizar Usuario")',
};

/** La plataforma responde con una alerta del navegador; estos textos distinguen el resultado. */
export const MENSAJES = {
  exito: /actualiz[oó] con [eé]xito/i,
  sinImagen: /no se carg[oó] ninguna imagen/i,
};

/** Se ejecuta dentro de la página (por eso va como texto): centro del primer texto visible de una celda. */
const PUNTO_DEL_TEXTO = `(td) => {
  const recorrido = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
  for (let n = recorrido.nextNode(); n; n = recorrido.nextNode()) {
    if (!(n.textContent || '').trim()) continue;
    const rango = document.createRange();
    rango.selectNodeContents(n);
    const caja = rango.getBoundingClientRect();
    return { x: caja.x + caja.width / 2, y: caja.y + caja.height / 2 };
  }
  return null;
}`;

const TIEMPO_MAX_MS = 25_000;

export const selectoresPendientes = (s: Record<string, string> = SELECTORES): string[] =>
  Object.entries(s)
    .filter(([, v]) => v.includes('__CONFIRMAR__'))
    .map(([k]) => k);

/**
 * Conector de demostración: actualiza la fotografía de una persona en Click Visitas automatizando el navegador con Playwright.
 * Se ejecuta en el servidor, hace una sola cosa (cargar la fotografía de la solicitud) y procesa de a una
 * solicitud por vez. Las credenciales salen de ENROLAMIENTO_USUARIO y ENROLAMIENTO_CLAVE y no se registran.
 */
@Injectable()
export class ConectorClickVisitas implements ConectorEnrolamiento {
  readonly nombre = 'click_visitas';
  private readonly log = new Logger('ConectorClickVisitas');
  private cola: Promise<unknown> = Promise.resolve();

  constructor(@Inject(ENTORNO) private readonly entorno: Entorno) {}

  enviar(d: DatosEnrolamiento): Promise<void> {
    const turno = this.cola.then(() => this.cargar(d));
    this.cola = turno.catch(() => undefined);
    return turno;
  }

  private async cargar(d: DatosEnrolamiento): Promise<void> {
    const { url, usuario, clave } = this.entorno.enrolamiento;
    if (!url || !usuario || !clave) {
      throw new ErrorServicioExterno('Faltan ENROLAMIENTO_URL, ENROLAMIENTO_USUARIO o ENROLAMIENTO_CLAVE.', undefined, false);
    }
    const pendientes = selectoresPendientes();
    if (pendientes.length) {
      throw new ErrorServicioExterno(`El conector Click Visitas no tiene configurados estos selectores: ${pendientes.join(', ')}.`, undefined, false);
    }

    const { chromium } = await import('playwright');
    // Para ver el navegador mientras trabaja (solo pruebas): ENROLAMIENTO_VER_NAVEGADOR=1
    const ver = process.env.ENROLAMIENTO_VER_NAVEGADOR === '1';
    const navegador = await chromium.launch({ headless: !ver, slowMo: ver ? 600 : 0, chromiumSandbox: false });
    let pagina: import('playwright').Page | undefined;
    let paso = 'inicio';
    try {
      const pag = await (await navegador.newContext({ locale: 'es-CL' })).newPage();
      pagina = pag;
      pag.setDefaultTimeout(TIEMPO_MAX_MS);
      const destino = (ruta: string) => new URL(ruta, url).toString();

      paso = 'login';
      await pag.goto(destino(SELECTORES.rutaLogin));
      await pag.fill(SELECTORES.campoUsuario, usuario);
      await pag.fill(SELECTORES.campoClave, clave);
      await pag.click(SELECTORES.botonIngresar);
      await pag.waitForSelector(SELECTORES.sesionIniciada);

      // La persona debe existir: se busca por correo y se edita su registro.
      paso = 'buscar usuario';
      await pag.goto(destino(SELECTORES.rutaListado));
      await pag.fill(SELECTORES.campoBuscar, d.usuario.correo);
      // La tabla se recarga tras escribir: se espera a que desaparezca el aviso "Procesando..." y a que se estabilice.
      await pag.waitForTimeout(600);
      await pag
        .waitForFunction('!/procesando|recuperando la informaci[oó]n/i.test(document.body.innerText)', undefined, { timeout: 10_000 })
        .catch(() => undefined);
      await pag.waitForTimeout(400);
      const fila = pag.locator('tbody tr', { hasText: d.usuario.correo });
      await fila.first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => undefined);
      const coincidencias = await fila.count();
      if (coincidencias === 0) {
        throw new ErrorServicioExterno('Click Visitas no tiene un usuario con ese correo.', undefined, false, 'No encontramos tu registro en Click Visitas. Acércate a la oficina de atención.');
      }
      if (coincidencias > 1) {
        throw new ErrorServicioExterno('Click Visitas tiene más de un usuario con ese correo.', undefined, false);
      }
      // El editor se abre con un clic sobre el número de ID. La celda es más ancha que el número, así que el clic se
      // da justo sobre el texto visible, como lo haría una persona.
      paso = 'abrir editor';
      const celda = fila.first().locator(SELECTORES.celdaEditar).first();
      const punto = (await celda.evaluate(PUNTO_DEL_TEXTO)) as { x: number; y: number } | null;
      const editorAbierto = () => pag.waitForSelector(SELECTORES.ventanaEditar, { timeout: 5_000 }).then(() => true, () => false);
      // Primera vía: el lápiz de la columna OPCIONES (última celda de la fila).
      await fila.first().locator('td:last-child').locator('a, button, i, span, svg').first().click({ timeout: 3_000 }).catch(() => undefined);
      let abierto = await editorAbierto();
      if (!abierto) {
        // Segunda vía: el texto que es solo un número (el ID), buscado por contenido y no por posición.
        await fila.first().getByText(/^\s*\d+\s*$/).first().click({ timeout: 3_000 }).catch(() => undefined);
        abierto = await editorAbierto();
      }
      if (!abierto && punto) {
        await pag.mouse.click(punto.x, punto.y);
        abierto = await editorAbierto();
      }
      if (!abierto) {
        // Última vía: clic en la primera celda de la fila.
        await celda.click({ timeout: 3_000 }).catch(() => undefined);
        abierto = await editorAbierto();
      }
      if (!abierto) throw new Error(`El editor de usuario no se abrió (fila con ${await fila.first().locator('td').count()} celdas: ${(await fila.first().innerText()).replace(/\s+/g, ' ').slice(0, 120)}).`);
      paso = 'instalación';
      // La lista de instalaciones se llena después de abrir el editor. Si queda sin selección, la plataforma
      // responde "Debe indicar una instalación": se deja marcada la de la sede (o la única disponible).
      const modal = pag.locator('.modal.show, .modal.in, .modal').filter({ hasText: 'Editar Usuario' }).first();
      const lista = pag.locator(SELECTORES.listaInstalaciones).first();
      const marcadas = () => lista.locator('option:checked').count().catch(() => -1);
      await lista.locator('option').first().waitFor({ state: 'attached', timeout: 8_000 }).catch(() => undefined);
      await pag.waitForTimeout(500);
      let n = await marcadas();
      if (n === 0) {
        const sede = lista.locator('option', { hasText: /puente alto/i }).first();
        const opcion = (await sede.count()) ? sede : lista.locator('option').first();
        const valor = await opcion.getAttribute('value').catch(() => null);
        if (valor !== null) await lista.selectOption([valor]).catch(() => undefined);
        n = await marcadas();
      }
      if (n <= 0) {
        // La lista no es un select normal: se hace clic sobre el texto de la sede, como lo haría una persona.
        await modal.getByText(/puente alto/i).first().click({ timeout: 3_000 }).catch(() => undefined);
        n = await marcadas();
      }
      this.log.log(`Instalaciones seleccionadas en el editor: ${n} (lista encontrada: ${(await lista.count()) > 0}).`);
      // Respaldo para diagnóstico: estructura del editor.
      await writeFile('click-visitas-editor.html', await modal.innerHTML().catch(() => '')).catch(() => undefined);
      paso = 'cargar foto';
      // Puede haber más de un campo de archivo en la página (otros formularios): se usa el del editor abierto.
      const campos = modal.locator('input[type="file"]');
      const total = await campos.count();
      await campos.first().setInputFiles(d.rutaFoto);
      const elegido = await campos.first().inputValue().catch(() => '');
      this.log.log(`Campos de archivo en el editor: ${total}; archivo elegido: ${elegido ? 'sí' : 'NO'}; ${d.rutaFoto.split(/[\\/]/).pop()}.`);
      if (!elegido) throw new Error('El editor no registró el archivo de la foto.');

      // El resultado llega en una alerta del navegador: se deja lista antes de pulsar el botón.
      const alerta = new Promise<string>((resolver, rechazar) => {
        const t = setTimeout(() => rechazar(new Error('Click Visitas no respondió tras guardar.')), TIEMPO_MAX_MS);
        pag.once('dialog', (dialogo) => {
          clearTimeout(t);
          const mensaje = dialogo.message();
          void dialogo.accept().then(() => resolver(mensaje), () => resolver(mensaje));
        });
      });
      alerta.catch(() => undefined);
      await pag.click(SELECTORES.botonGuardar);
      paso = 'guardar';
      const mensaje = (await alerta).trim().slice(0, 150);
      if (MENSAJES.sinImagen.test(mensaje)) {
        throw new ErrorServicioExterno('Click Visitas actualizó el perfil pero no recibió la imagen.', undefined, false);
      }
      if (!MENSAJES.exito.test(mensaje)) {
        throw new ErrorServicioExterno(`Click Visitas rechazó la actualización: ${mensaje}`, undefined, false);
      }
      this.log.log(`Enrolamiento ${d.enrolamientoId} cargado en Click Visitas.`);
    } catch (e) {
      if (e instanceof ErrorServicioExterno) throw e;
      if (pagina) await pagina.screenshot({ path: 'click-visitas-error.png', fullPage: true }).catch(() => undefined);
      // Tiempo de espera agotado, cambio en las pantallas, sin red: falla técnica, se puede reintentar.
      let donde = '';
      try { donde = pagina ? ` (paso: ${paso}, pantalla ${new URL(pagina.url()).pathname})` : ''; } catch { /* sin pantalla */ }
      throw new ErrorServicioExterno(`Falló la automatización de Click Visitas${donde}: ${(e as Error).message.split('\n')[0]}`);
    } finally {
      await navegador.close().catch(() => undefined);
    }
  }
}
