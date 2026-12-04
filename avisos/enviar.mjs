// 04/12/2026 (Patry): manda los avisos de GestInmo a los móviles suscritos.
// Lee las suscripciones de la nube (Firestore, documento app_push_subs) con
// la cuenta de servicio guardada en el secreto FIREBASE_SA de GitHub.
// OJO: los registros de GitHub de este repositorio son PÚBLICOS — aquí no se
// escribe nunca ningún dato (ni direcciones, ni importes, ni suscripciones):
// solo recuentos y códigos de respuesta.
import admin from 'firebase-admin';
import webpush from 'web-push';

const modo = process.argv[2] || 'prueba';
let sa = {};
try { sa = JSON.parse(process.env.FIREBASE_SA || '{}'); } catch (e) {}
if (!sa.private_key) { console.error('Falta el secreto FIREBASE_SA (o no es un JSON válido).'); process.exit(1); }

admin.initializeApp({ credential: admin.credential.cert(sa) });
const db = admin.firestore();

const snap = await db.collection('gestinmo_data').doc('app_push_subs').get();
let subs = {};
try { subs = snap.exists ? JSON.parse(snap.data().value || '{}') : {}; } catch (e) { subs = {}; }
const lista = Object.values(subs).filter(s => s && !s.deleted && s.endpoint && s.vapidPub && s.vapidPriv);
console.log('Aparatos suscritos: ' + lista.length);
if (!lista.length) process.exit(0);

let mensajes = [];
if (modo === 'prueba') {
  mensajes = [{ title: 'GestInmo · Prueba', body: 'Si ves esto, los avisos funcionan ✅', tag: 'prueba' }];
}

let ok = 0, fallos = 0;
for (const s of lista) {
  for (const m of mensajes) {
    try {
      const r = await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(m),
        { TTL: 6 * 3600, urgency: 'normal', vapidDetails: { subject: 'https://okartap.github.io/gestinmo/', publicKey: s.vapidPub, privateKey: s.vapidPriv } }
      );
      ok++; console.log('Enviado a ' + (s.aparato || 'aparato') + ' → ' + r.statusCode);
    } catch (e) {
      fallos++; console.log('Fallo en ' + (s.aparato || 'aparato') + ' → ' + (e.statusCode || e.message));
    }
  }
}
console.log('Enviados: ' + ok + ' · Fallos: ' + fallos);
process.exit(fallos && !ok ? 1 : 0);
