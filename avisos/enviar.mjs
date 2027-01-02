// 04/12/2026 (Patry): manda los avisos de GestInmo a los móviles suscritos.
// 16/12/2026: además de la prueba, el modo "diario" manda a las 7:00 (España)
// los avisos que la app dejó programados para hoy (documento app_avisos_prog)
// y apunta los enviados (colección gestinmo_avisos) para no repetirlos.
// Lee la nube (Firestore) con la cuenta de servicio del secreto FIREBASE_SA.
// OJO: los registros de GitHub de este repositorio son PÚBLICOS — aquí no se
// escribe nunca ningún dato (ni textos de avisos, ni importes, ni direcciones):
// solo recuentos y códigos de respuesta.
import admin from 'firebase-admin';
import webpush from 'web-push';

const modo = process.argv[2] || 'prueba';
let sa = {};
try { sa = JSON.parse(process.env.FIREBASE_SA || '{}'); } catch (e) {}
if (!sa.private_key) { console.error('Falta el secreto FIREBASE_SA (o no es un JSON válido).'); process.exit(1); }

// Fecha y hora de España (cambia sola con el horario de verano)
const partes = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(p => [p.type, p.value]));
const hoy = `${partes.year}-${partes.month}-${partes.day}`, hora = parseInt(partes.hour, 10);
const sumaDias = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// GitHub lanza el diario a las 5:00 y a las 6:00 UTC: solo sigue la ejecución que cae a partir de las 7:00 de España.
if (modo === 'diario' && hora < 7) { console.log('Aún no son las 7:00 en España; lo hará la siguiente ejecución.'); process.exit(0); }

admin.initializeApp({ credential: admin.credential.cert(sa) });
const db = admin.firestore();

const leerValor = async (doc) => { const s = await db.collection('gestinmo_data').doc(doc).get(); try { return s.exists ? JSON.parse(s.data().value || 'null') : null; } catch (e) { return null; } };

// 26/12/2026: modo "diag" — comprueba si la app ha dejado la lista de avisos en la nube.
// Solo escribe recuentos y fechas (nunca textos ni datos).
if (modo === 'diag') {
  for (const d of ['app_avisos_prog', 'app_push_subs', 'app_avisos_estado', 'app_registro_actividad', 'inmuebles_seguros_mediador', 'fin_hipotecas_patricio', 'fin_letras_patrimer', 'app_ultimo_backup_drive', 'contratos_lista', 'fin_tesoreria_manual', 'patricio_emergencia']) {
    const s = await db.collection('gestinmo_data').doc(d).get();
    if (!s.exists) { console.log(d + ': NO EXISTE'); continue; }
    let v = null; try { v = JSON.parse(s.data().value || 'null'); } catch (e) {}
    const n = Array.isArray(v) ? v.length : (v && Array.isArray(v.items) ? v.items.length : (v && typeof v === 'object' ? Object.keys(v).length : 0));
    if (d === 'app_avisos_prog' && v && Array.isArray(v.items)) { const f = {}; v.items.forEach(x => { f[x.fecha] = (f[x.fecha] || 0) + 1; }); console.log('  fechas (solo recuento): ' + Object.keys(f).sort().map(k => k.slice(5) + '×' + f[k]).join(' ')); }
    if (d === 'app_push_subs' && v && typeof v === 'object') console.log('  móviles: ' + Object.values(v).filter(x => x && !x.deleted && x.endpoint).length + ' activos de ' + Object.keys(v).length);
    console.log(d + ': existe · elementos ' + n + ' · actualizado ' + (s.data().updatedAt && s.data().updatedAt.toDate ? s.data().updatedAt.toDate().toISOString() : String(s.data().updatedAt || '?')) + (v && v.gen ? ' · calculada ' + v.gen : ''));
  }
  // 02/01/2027: qué documentos se han subido en los últimos 8 días (solo nombre y hora)
  const todos = await db.collection('gestinmo_data').select('updatedAt').get(), lim = new Date(Date.now() - 8 * 86400000).toISOString();
  todos.docs.map(x => [x.id, x.data().updatedAt]).map(([k, u]) => [k, u && u.toDate ? u.toDate().toISOString() : String(u || '')]).filter(x => x[1] >= lim).sort((a, b) => (a[1] < b[1] ? 1 : -1)).forEach(x => console.log('reciente ' + x[1].slice(0, 19) + ' ' + x[0]));
  process.exit(0);
}
const subs = (await leerValor('app_push_subs')) || {};
const lista = Object.entries(subs).filter(([, s]) => s && !s.deleted && s.endpoint && s.vapidPub && s.vapidPriv).map(([id, s]) => Object.assign({ _id: id }, s));
// 16/12/2026: estado para la vigilancia de la app (última ejecución y móviles que ya no aceptan avisos).
// Va en gestinmo_data/app_avisos_estado; la app solo lo lee. Sin textos ni datos personales.
const estado = { ultima: new Date().toISOString(), modo, enviados: 0, fallos: 0, caducados: [] };
const guardarEstado = async () => { if (modo !== 'diario') return; try { await db.collection('gestinmo_data').doc('app_avisos_estado').set({ key: 'app:avisos_estado', value: JSON.stringify(estado), updatedAt: estado.ultima }); } catch (e) { console.log('No se pudo guardar el estado'); } };
console.log('Aparatos suscritos: ' + lista.length);
if (!lista.length) { await guardarEstado(); process.exit(0); }

let mensajes = [], refEnv = null, enviados = {};
if (modo === 'prueba') {
  mensajes = [{ title: 'GestInmo · Prueba', body: 'Si ves esto, los avisos funcionan ✅', tag: 'prueba' }];
} else if (modo === 'diario') {
  const prog = (await leerValor('app_avisos_prog')) || {};
  refEnv = db.collection('gestinmo_avisos').doc('enviados');
  const e = await refEnv.get(); enviados = (e.exists && e.data().ids) || {};
  const desde = sumaDias(hoy, -3); // si un día GitHub no se ejecutó, se recuperan los de los 3 días anteriores
  mensajes = (prog.items || []).filter(x => x && x.id && x.fecha && x.fecha <= hoy && x.fecha >= desde && !enviados[x.id]).slice(0, 15).map(x => ({
    id: x.id, title: x.title || 'GestInmo', body: x.body || '', tag: x.id, nav: x.nav || null,
    url: './gestinmo.html' + (x.nav ? '?av=' + encodeURIComponent(JSON.stringify(x.nav)) : '')
  }));
  // 16/12/2026 · Avisos 21 y 22, calculados aquí con el registro de actividad (nacen en el móvil de Mercedes):
  // 21 · posible fallo de protección: uno por caso, a la mañana siguiente (o en cuanto se vea, hasta 3 días)
  // 22 · accesos de Mercedes del día anterior (+ intentos bloqueados), un aviso por día
  try {
    const reg = (await leerValor('app_registro_actividad')) || [];
    const diaMad = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
    const horaMad = (iso) => new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
    const ayer = sumaDias(hoy, -1);
    const extra = [];
    for (const e of (Array.isArray(reg) ? reg : [])) {
      if (!e || e.tipo !== 'posible_fuga' || !e.ts) continue;
      const d = diaMad(e.ts); if (d < desde || d >= hoy) continue;
      extra.push({ id: 'fuga:' + (e.id || e.ts), title: '🚨 Seguridad', body: 'Posible fallo de protección: se guardó un cambio en modo Visualización (' + d.slice(8, 10) + '/' + d.slice(5, 7) + '). Revísalo.', nav: { accion: 'registro' } });
    }
    const delDia = (Array.isArray(reg) ? reg : []).filter(e => e && e.ts && diaMad(e.ts) === ayer);
    const acc = delDia.filter(e => e.tipo === 'acceso').sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    const blq = delDia.filter(e => e.tipo === 'bloqueado').length;
    if (acc.length) {
      const quien = acc[acc.length - 1].usuario || 'Mercedes';
      extra.push({ id: 'acc:' + ayer, title: '👤 Accesos', body: quien + ' entró ayer ' + acc.length + (acc.length === 1 ? ' vez' : ' veces') + ' (la última a las ' + horaMad(acc[acc.length - 1].ts) + ')' + (blq ? ' · ' + blq + (blq === 1 ? ' intento bloqueado' : ' intentos bloqueados') : '') + '.', nav: { accion: 'registro' } });
    }
    for (const x of extra) if (!enviados[x.id]) mensajes.push(Object.assign(x, { tag: x.id, url: './gestinmo.html?av=' + encodeURIComponent(JSON.stringify(x.nav)) }));
  } catch (e) { console.log('No se pudo leer el registro de actividad'); }
  console.log('Avisos para hoy: ' + mensajes.length + (prog.gen ? ' · lista calculada hace ' + Math.floor((Date.now() - Date.parse(prog.gen)) / 86400000) + ' día(s)' : ' · sin lista'));
}
if (!mensajes.length) { await guardarEstado(); process.exit(0); }

let ok = 0, fallos = 0; const okIds = new Set();
for (const s of lista) {
  for (const m of mensajes) {
    try {
      const r = await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ title: m.title, body: m.body, tag: m.tag, url: m.url, nav: m.nav }),
        { TTL: 12 * 3600, urgency: 'normal', vapidDetails: { subject: 'https://okartap.github.io/gestinmo/', publicKey: s.vapidPub, privateKey: s.vapidPriv } }
      );
      ok++; if (m.id) okIds.add(m.id); console.log('Enviado a ' + (s.aparato || 'aparato') + ' → ' + r.statusCode);
    } catch (e) {
      fallos++; console.log('Fallo en ' + (s.aparato || 'aparato') + ' → ' + (e.statusCode || e.message));
      if ((e.statusCode === 404 || e.statusCode === 410) && !estado.caducados.includes(s._id)) estado.caducados.push(s._id); // ese móvil ya no acepta avisos
    }
  }
}
if (refEnv && okIds.size) {
  const limite = sumaDias(hoy, -120), nuevo = {};
  for (const [k, f] of Object.entries(enviados)) if (f >= limite) nuevo[k] = f; // se olvidan los de hace más de 4 meses
  for (const k of okIds) nuevo[k] = hoy;
  await refEnv.set({ ids: nuevo, actualizado: new Date().toISOString() });
}
estado.enviados = ok; estado.fallos = fallos; await guardarEstado();
console.log('Enviados: ' + ok + ' · Fallos: ' + fallos);
process.exit(fallos && !ok ? 1 : 0);
