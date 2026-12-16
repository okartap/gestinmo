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
