'use strict';

// ---------------------------------------------------------------------------
// Archivio (IndexedDB)
//
// Un post ha questa forma:
//   { id, data: 'AAAA-MM-GG', ora: 'HH:MM', testo, tags: ['Viaggi', ...], umore: 'Felice',
//     foto: [File, ...], creato: timestamp, modificato: timestamp }
// L'ora e l'umore sono '' se non sono indicati. Un ricordo dell'archivio (vedi "Archivio")
// ha in più raccolta: 'Libri' e campi: { Titolo: '...', Giudizio: 8 }; gli altri non li hanno.
//
// Nello stesso archivio stanno altri due tipi di record (vedi "Oggi"), che
// viaggiano come i ricordi:
//   { id: 'giornata-AAAA-MM-GG', tipo: 'giornata', data, stella: true,
//     scelte: { Hobby: ['Musical'], 'Come sto': { Energia: 6 }, 'Caffè': { 'Caffè': 3 } },
//     foto: [], creato, modificato }
//   { id: 'impostazioni-gruppi', tipo: 'gruppi', gruppi: [{ nome, tipo, opzioni: [...], estremi }],
//     offerti: [...], collegamenti: { Scatti: { gruppo, voce } }, foto: [], creato, modificato }
// Il nome di ogni File è quello che la foto ha nella cartella photos/.
//
// Nell'archivio le foto non sono File ma { nome, dati: ArrayBuffer }: Safari
// perde le foto se si rimette nell'archivio un Blob letto dall'archivio stesso.
// La conversione avviene solo qui (perArchivio, daArchivio); il resto dell'app
// vede sempre dei File, che vivono in memoria.
//
// Un ricordo eliminato non sparisce dall'archivio: al suo posto resta il
// segnaposto { id, eliminato: true, modificato }, che serve a far arrivare
// l'eliminazione anche agli altri dispositivi (vedi sincronizza).
// ---------------------------------------------------------------------------

const DB_NOME = 'diario';
const DB_VERSIONE = 8;
const STORE = 'posts';

const dbPronto = new Promise((resolve, reject) => {
  const req = indexedDB.open(DB_NOME, DB_VERSIONE);
  // Le versioni cambiano solo la forma dei post, che non vengono riscritti: li adatta daArchivio quando li legge.
  req.onupgradeneeded = (e) => {
    if (e.oldVersion < 1) req.result.createObjectStore(STORE, { keyPath: 'id' });
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function conStore(modo, operazione) {
  const db = await dbPronto;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, modo);
    const req = operazione(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

async function perArchivio(post) {
  const foto = await Promise.all(post.foto.map(async (f) => ({ nome: f.name, dati: await f.arrayBuffer() })));
  return { ...post, foto };
}

function daArchivio(salvato) {
  if (salvato.tipo === 'giornata') return { ...salvato, scelte: scelteDi(salvato) };
  if (salvato.eliminato || salvato.tipo) return salvato;
  const foto = salvato.foto.map((f, i) => (f instanceof Blob
    // versioni 1 e 2: Blob o File salvati direttamente, i più vecchi senza nome
    ? new File([f], f.name || `${salvato.data}_${salvato.id}_${i + 1}.jpg`, { type: 'image/jpeg' })
    : new File([f.dati], f.nome, { type: 'image/jpeg' })));
  // Una voce di una raccolta poi unita a un'altra (vedi RACCOLTE_UNITE) passa nella nuova.
  const raccolta = RACCOLTE_UNITE[salvato.raccolta] ? { raccolta: RACCOLTE_UNITE[salvato.raccolta] } : {};
  return { ...salvato, ora: salvato.ora || '', umore: salvato.umore || '', foto, ...raccolta };
}

const leggiPosts = async () => (await conStore('readonly', (s) => s.getAll())).map(daArchivio);

// I byte delle foto vanno letti prima di aprire la transazione, che non aspetta.
async function salvaPost(post) {
  const daSalvare = post.eliminato ? post : await perArchivio(post);
  return conStore('readwrite', (s) => s.put(daSalvare));
}

// ---------------------------------------------------------------------------
// Utilità
// ---------------------------------------------------------------------------

// Dal 13 dicembre 2026 (prima 1600 e 0.85): circa metà del peso, sul telefono quasi uguale.
const FOTO_LATO_MAX = 1280;
const FOTO_QUALITA = 0.75;
// Dal 18 dicembre 2026 le foto nuove vanno sul deposito (Drive) in una copia grande, che il
// diario non tiene: vedi "Le copie grandi", nella sezione del deposito.
const FOTO_GRANDE_LATO = 2560;
const FOTO_GRANDE_QUALITA = 0.85;

const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...figli) {
  const nodo = Object.assign(document.createElement(tag), props);
  nodo.append(...figli);
  return nodo;
}

function nuovoId() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

// I tag cominciano sempre con la maiuscola: "viaggi" diventa "Viaggi".
function maiuscolaIniziale(testo) {
  return testo.charAt(0).toLocaleUpperCase('it') + testo.slice(1);
}

// I ricordi con tag scritti prima di questa regola vengono corretti e salvati come
// modificati, così la correzione arriva anche al deposito e agli altri dispositivi.
// Restituisce quanti ne ha corretti; se uno non si riesce a salvare resta com'è.
async function correggiTag(tutti) {
  let corretti = 0;
  for (const p of tutti) {
    if (p.eliminato || p.tipo || p.tags.every((t) => t === maiuscolaIniziale(t))) continue;
    try {
      await salvaPost({ ...p, tags: [...new Set(p.tags.map(maiuscolaIniziale))], modificato: Date.now() });
      corretti++;
    } catch (err) {
      console.error('Tag non corretti per il ricordo ' + p.id, err);
    }
  }
  return corretti;
}

// 'AAAA-MM-GG' da anno, mese (0 = gennaio) e giorno
function dataDa(anno, mese, giorno) {
  const due = (n) => String(n).padStart(2, '0');
  return `${anno}-${due(mese + 1)}-${due(giorno)}`;
}

function oggi() {
  const d = new Date();
  return dataDa(d.getFullYear(), d.getMonth(), d.getDate());
}

function oraAdesso() {
  return new Date().toTimeString().slice(0, 5);
}

function dataLeggibile(data) {
  return new Date(data + 'T00:00').toLocaleDateString('it-IT', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
}

// Riduce la foto a FOTO_LATO_MAX (o a `lato`) sul lato lungo e la converte in JPEG.
function ridimensionaFoto(file, lato = FOTO_LATO_MAX, qualita = FOTO_QUALITA) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scala = Math.min(1, lato / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.naturalWidth * scala);
      canvas.height = Math.round(img.naturalHeight * scala);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Conversione foto fallita'))),
        'image/jpeg',
        qualita,
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Foto non leggibile: ' + file.name));
    };
    img.src = url;
  });
}

// Riduce una volta le foto già salvate alle misure di adesso, con lo stesso nome. I ricordi non
// cambiano e `modificato` resta com'è, quindi verso il deposito non parte niente: sul Drive restano
// le copie grandi (lì le foto non si sovrascrivono mai). Si fa da Impostazioni, su ogni
// dispositivo. Una foto che non scende almeno del 10% resta com'è; un ricordo cambiato nel
// frattempo (per esempio arrivato dal Drive) si salta.
async function riduciFoto(stato) {
  const conFoto = posts.filter((p) => p.foto.length);
  const mb = (byte) => numeroLeggibile(arrotonda(byte / 1048576)) + ' MB';
  const prima = somma(conFoto.flatMap((p) => p.foto.map((f) => f.size)));
  const quante = conFoto.reduce((n, p) => n + p.foto.length, 0);
  if (!confirm(`Ridurre ${quante} foto (${mb(prima)}) a ${FOTO_LATO_MAX} px? Restano con lo stesso nome; sul Drive restano le copie grandi. Meglio fare prima un backup.`)) return;
  let dopo = 0;
  let fatte = 0;
  for (const post of conFoto) {
    const foto = [];
    for (const f of post.foto) {
      let nuova = f;
      try {
        const ridotta = await ridimensionaFoto(f);
        if (ridotta.size < f.size * 0.9) nuova = new File([ridotta], f.name, { type: 'image/jpeg' });
      } catch (err) {
        console.error(err);
      }
      foto.push(nuova);
      dopo += nuova.size;
      stato.textContent = `Riduco… ${++fatte} di ${quante}`;
    }
    const attuale = posts.find((p) => p.id === post.id);
    if (attuale && attuale.modificato === post.modificato && foto.some((f, i) => f !== post.foto[i])) await salvaPost({ ...post, foto });
  }
  await ricarica();
  alert(`Fatto: da ${mb(prima)} a ${mb(dopo)}.`);
}

// Dà un nome alle foto appena aggiunte nel modulo; quelle che ce l'hanno restano com'erano.
function conNome(foto, data) {
  return foto.map((f) => (f.name ? f : new File([f], `${data}_${nuovoId()}.jpg`, { type: 'image/jpeg' })));
}

// ---------------------------------------------------------------------------
// Stato
// ---------------------------------------------------------------------------

let posts = [];
let eliminati = []; // segnaposto dei ricordi eliminati
let giornate = []; // quello che è stato segnato giorno per giorno
let eventi = []; // viaggi, feste...: vedi la sezione Eventi
let impostazioniGruppi = null; // i gruppi personalizzati; null finché si usano quelli di base
let filtroTag = null;

// Stato del modulo aperto
let inModifica = null; // post in modifica, oppure null se è nuovo
let formFoto = [];
let formTags = [];
let formUmore = '';
let formRaccolta = '';
let formCampi = {};

// URL temporanei delle immagini mostrate, da liberare a ogni ridisegno
let urlTimeline = [];
let urlAnteprime = [];

// Map(tag -> in quanti ricordi compare)
function contaTag(elenco) {
  const conteggio = new Map();
  for (const p of elenco) for (const t of tagArgomento(p)) conteggio.set(t, (conteggio.get(t) || 0) + 1);
  return conteggio;
}

// Tutti i tag, dal più usato
function tuttiITags() {
  const conteggio = contaTag(posts);
  return [...conteggio.keys()].sort((a, b) => conteggio.get(b) - conteggio.get(a) || a.localeCompare(b, 'it'));
}

async function ricarica() {
  const tutti = await leggiPosts();
  if (await correggiTag(tutti)) return ricarica();
  eliminati = tutti.filter((p) => p.eliminato);
  giornate = tutti.filter((p) => p.tipo === 'giornata');
  eventi = tutti.filter((p) => p.tipo === 'evento');
  impostazioniGruppi = tutti.find((p) => p.tipo === 'gruppi') || null;
  posts = tutti.filter((p) => !p.eliminato && !p.tipo);
  posts.sort((a, b) => b.data.localeCompare(a.data) || b.ora.localeCompare(a.ora) || b.creato - a.creato);
  if (filtroTag && !tuttiITags().includes(filtroTag)) filtroTag = null;
  disegnaFiltri();
  disegnaPagina();
  aggiornaStatoBackup();
  codaCopia = codaCopia.then(sincronizza);
}

// ---------------------------------------------------------------------------
// Eventi
//
// Un evento (un viaggio, una festa, un capodanno) è una scheda a sé nello stesso archivio:
//   { id: 'evento-…', tipo: 'evento', nome, dal: 'AAAA-MM-GG', al: 'AAAA-MM-GG', luoghi: [], foto: [], creato, modificato }
// Vale per tutti i giorni da `dal` ad `al` (uguali se dura un giorno), senza segnarli uno per uno.
// Un ricordo ci si collega con `evento: id` (vedi il modulo). Viaggia col deposito e col backup
// come le giornate. Si sceglie o si crea sempre col pannello (apriSceltaEvento), da Oggi e dal
// modulo; si modifica con la scheda (apriSchedaEvento).
// ---------------------------------------------------------------------------

const GRUPPO_EVENTI = 'Eventi'; // il gruppo di Oggi dove si vedono e si aggiungono
const eventoDi = (id) => eventi.find((e) => e.id === id);
const fineDi = (evento) => evento.al || evento.dal;
const eventiDel = (data) => eventi.filter((e) => e.dal <= data && data <= fineDi(e));
const eventiRecenti = () => [...eventi].sort((a, b) => b.dal.localeCompare(a.dal));

// "14 nov 2026", "12–15 nov 2026", "30 nov – 2 dic 2026", "31 dic 2025 – 1 gen 2026"
function scriviDateEvento(evento) {
  const scritta = (data, opzioni) => new Date(data + 'T00:00').toLocaleDateString('it-IT', opzioni);
  const fine = fineDi(evento);
  const completa = { day: 'numeric', month: 'short', year: 'numeric' };
  if (fine === evento.dal) return scritta(fine, completa);
  if (evento.dal.slice(0, 7) === fine.slice(0, 7)) return `${Number(evento.dal.slice(8))}–${scritta(fine, completa)}`;
  const stessoAnno = evento.dal.slice(0, 4) === fine.slice(0, 4);
  return `${scritta(evento.dal, stessoAnno ? { day: 'numeric', month: 'short' } : completa)} – ${scritta(fine, completa)}`;
}
const descriviEvento = (evento) => [scriviDateEvento(evento), evento.luoghi.join(', ')].filter(Boolean).join(' · ');

function salvaEvento(evento) {
  const salvato = { ...evento, modificato: Date.now() };
  eventi = [...eventi.filter((e) => e.id !== evento.id), salvato];
  registra(salvato);
  disegnaPagina();
  return salvato;
}

// Eliminare un evento è una scelta esplicita (dalla scheda): come per i ricordi resta un
// segnaposto, così l'eliminazione arriva agli altri dispositivi. I ricordi collegati restano.
function eliminaEvento(evento) {
  if (!confirm(`Eliminare l'evento «${evento.nome}»? I ricordi restano, solo non saranno più collegati.`)) return false;
  const segnaposto = { id: evento.id, eliminato: true, modificato: Date.now() };
  eventi = eventi.filter((e) => e.id !== evento.id);
  eliminati = [...eliminati, segnaposto];
  registra(segnaposto);
  disegnaPagina();
  return true;
}

const barraEvento = (titolo, destra = el('span')) => el('div', { className: 'dlg-barra' },
  el('button', { type: 'button', className: 'btn-testo', textContent: 'Chiudi', onclick: () => $('dlg-evento').close() }),
  el('h2', { textContent: titolo }),
  destra);

// Il pannello per scegliere un evento: si cerca per nome o luogo; a campo vuoto ci sono prima
// quelli del giorno, poi i più recenti; in fondo si crea un evento nuovo col nome scritto.
//   data: il giorno di cui si parla; attuale: l'id già scelto (si può togliere)
//   scegli(evento | null): chiamata con la scelta
function apriSceltaEvento({ data, attuale = '', scegli }) {
  const campo = el('input', {
    type: 'text',
    className: 'ricerca-campo',
    placeholder: 'Cerca, o scrivi il nome di uno nuovo',
    autocomplete: 'off',
    autocapitalize: 'sentences',
    enterKeyHint: 'done',
  });
  const elenco = el('div', { className: 'eventi-elenco' });
  const prendi = (evento) => { $('dlg-evento').close(); scegli(evento); };
  const riga = (evento) => el('button', { type: 'button', className: 'evento-riga' + (evento.id === attuale ? ' scelto' : ''), onclick: () => prendi(evento) },
    el('strong', { textContent: evento.nome + (evento.id === attuale ? ' ✓' : '') }),
    el('span', { textContent: descriviEvento(evento) }));
  const titolo = (testo) => el('h3', { className: 'eventi-titolo', textContent: testo });
  const trovati = () => {
    const cercato = campo.value.trim().toLowerCase();
    return eventiRecenti().filter((e) => e.nome.toLowerCase().includes(cercato) || e.luoghi.some((l) => l.toLowerCase().includes(cercato)));
  };
  const nuovo = () => apriSchedaEvento(null, { nome: maiuscolaIniziale(campo.value.trim()), dal: data, al: data, poi: scegli });
  const aggiorna = () => {
    const scritto = campo.value.trim();
    const blocchi = [];
    if (scritto) {
      blocchi.push(...trovati().slice(0, 12).map(riga));
    } else {
      const delGiorno = eventiDel(data);
      if (delGiorno.length) blocchi.push(titolo('In questo giorno'), ...delGiorno.map(riga));
      const altri = eventiRecenti().filter((e) => !delGiorno.includes(e)).slice(0, 8);
      if (altri.length) blocchi.push(titolo(delGiorno.length ? 'Altri, dai più recenti' : 'I più recenti'), ...altri.map(riga));
    }
    blocchi.push(el('button', { type: 'button', className: 'btn-secondario evento-nuovo', textContent: scritto ? `+ Nuovo evento «${maiuscolaIniziale(scritto)}»` : '+ Nuovo evento', onclick: nuovo }));
    if (attuale) blocchi.push(el('button', { type: 'button', className: 'btn-testo evento-togli', textContent: 'Togli l\'evento', onclick: () => prendi(null) }));
    elenco.replaceChildren(...blocchi);
  };
  campo.oninput = aggiorna;
  // Invio: se ne resta uno solo che corrisponde lo prende, se no ne crea uno nuovo con quel nome.
  campo.onkeydown = (e) => {
    if (e.key !== 'Enter' || !campo.value.trim()) return;
    e.preventDefault();
    const quali = trovati();
    if (quali.length === 1) prendi(quali[0]);
    else nuovo();
  };
  aggiorna();
  $('evento-contenuto').replaceChildren(barraEvento('Evento'), el('div', { className: 'evento-corpo' }, campo, elenco));
  if (!$('dlg-evento').open) $('dlg-evento').showModal();
  document.activeElement.blur();
}

// La scheda di un evento, per crearlo (evento null) o cambiarlo: nome, date, luoghi.
//   nome, dal, al: per uno nuovo, come parte; poi(evento): chiamata dopo il salvataggio
function apriSchedaEvento(evento, { nome = '', dal = oggi(), al = dal, poi } = {}) {
  const base = evento || { id: 'evento-' + nuovoId(), tipo: 'evento', nome, dal, al, luoghi: [], foto: [], creato: Date.now() };
  let luoghi = [...base.luoghi];
  const campoNome = el('input', { type: 'text', value: base.nome, placeholder: 'Per esempio: Viaggio a…', autocapitalize: 'sentences' });
  const campoDal = el('input', { type: 'date', value: base.dal });
  const campoAl = el('input', { type: 'date', value: fineDi(base) });
  const piuGiorni = el('input', { type: 'checkbox', checked: fineDi(base) !== base.dal });
  const rigaAl = el('label', { className: 'campo', hidden: !piuGiorni.checked }, el('span', { textContent: 'Fino al' }), campoAl);
  piuGiorni.onchange = () => {
    rigaAl.hidden = !piuGiorni.checked;
    if (piuGiorni.checked && campoAl.value <= campoDal.value) campoAl.value = campoDal.value;
  };
  // I luoghi: chip, un campo e sotto quelli già usati in altri eventi.
  const sceltiLuoghi = el('div', { className: 'chips' });
  const campoLuogo = el('input', { type: 'text', placeholder: 'Aggiungi un luogo e premi Invio', autocomplete: 'off', autocapitalize: 'sentences', enterKeyHint: 'done' });
  const propostiLuoghi = el('div', { className: 'chips suggeriti' });
  const tuttiILuoghi = tuttiILuoghiUsati();
  const aggiungiLuogo = (luogo) => {
    const pulito = maiuscolaIniziale(luogo.trim().replace(/\s+/g, ' '));
    if (pulito && !luoghi.some((l) => stessoNome(l, pulito))) luoghi.push(tuttiILuoghi.find((l) => stessoNome(l, pulito)) || pulito);
    campoLuogo.value = '';
    disegnaLuoghi();
  };
  const disegnaLuoghi = () => {
    sceltiLuoghi.replaceChildren(...luoghi.map((l) => el('button', { type: 'button', className: 'chip attivo', textContent: '📍 ' + l + ' ×', onclick: () => { luoghi = luoghi.filter((x) => x !== l); disegnaLuoghi(); } })));
    const cercato = campoLuogo.value.trim().toLowerCase();
    propostiLuoghi.replaceChildren(...tuttiILuoghi.filter((l) => !luoghi.includes(l) && l.toLowerCase().includes(cercato)).slice(0, 6)
      .map((l) => el('button', { type: 'button', className: 'chip', textContent: '📍 ' + l, onclick: () => aggiungiLuogo(l) })));
  };
  campoLuogo.oninput = disegnaLuoghi;
  campoLuogo.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); aggiungiLuogo(campoLuogo.value); }
  };
  disegnaLuoghi();

  const salva = () => {
    const nomeScritto = campoNome.value.trim().replace(/\s+/g, ' ');
    if (!nomeScritto) { alert('Dai un nome all\'evento.'); return; }
    if (campoLuogo.value.trim()) aggiungiLuogo(campoLuogo.value); // un luogo scritto ma non confermato vale comunque
    let [inizio, fine] = [campoDal.value || oggi(), piuGiorni.checked ? campoAl.value || campoDal.value : campoDal.value || oggi()];
    if (fine < inizio) [inizio, fine] = [fine, inizio];
    const salvato = salvaEvento({ ...base, nome: maiuscolaIniziale(nomeScritto), dal: inizio, al: fine, luoghi });
    $('dlg-evento').close();
    if (poi) poi(salvato);
  };
  $('evento-contenuto').replaceChildren(
    barraEvento(evento ? 'Modifica evento' : 'Nuovo evento', el('button', { type: 'button', className: 'btn-primario', textContent: 'Salva', onclick: salva })),
    el('div', { className: 'evento-corpo' },
      el('label', { className: 'campo' }, el('span', { textContent: 'Nome' }), campoNome),
      el('label', { className: 'campo' }, el('span', { textContent: 'Data' }), campoDal),
      el('label', { className: 'evento-piu-giorni' }, piuGiorni, ' Dura più giorni'),
      rigaAl,
      el('div', { className: 'campo' }, el('span', { textContent: 'Luoghi' }), sceltiLuoghi, campoLuogo, propostiLuoghi),
      evento ? el('button', { type: 'button', className: 'btn-pericolo', textContent: 'Elimina evento', onclick: () => { if (eliminaEvento(evento)) $('dlg-evento').close(); } }) : ''));
  if (!$('dlg-evento').open) $('dlg-evento').showModal();
  if (!evento && !nome) campoNome.focus();
  else document.activeElement.blur();
}

// In Oggi il gruppo Eventi mostra gli eventi che comprendono il giorno e "+ Evento".
function disegnaEventiOggi(data) {
  const delGiorno = eventiDel(data);
  return el('div', { className: 'ricerca' },
    delGiorno.length ? el('div', { className: 'eventi-del-giorno' }, ...delGiorno.map((evento) => el('button', {
      type: 'button',
      className: 'evento-riga scelto',
      onclick: () => apriSchedaEvento(evento),
    }, el('strong', { textContent: '🗓️ ' + evento.nome }), el('span', { textContent: descriviEvento(evento) })))) : '',
    el('div', { className: 'chips' }, el('button', {
      type: 'button',
      className: 'chip chip-aggiungi',
      textContent: '+ Evento',
      onclick: () => apriSceltaEvento({ data, scegli: (evento) => evento && aggiungiGiornoAEvento(evento, data) }),
    })));
}

// Scelto in Oggi un evento che non comprende quel giorno: lo si allunga fino a lì (chiedendo).
function aggiungiGiornoAEvento(evento, data) {
  if (evento.dal <= data && data <= fineDi(evento)) return;
  const dal = data < evento.dal ? data : evento.dal;
  const al = data > fineDi(evento) ? data : fineDi(evento);
  if (!confirm(`«${evento.nome}» comprenderà anche questo giorno: ${scriviDateEvento({ dal, al })}. Va bene?`)) return;
  salvaEvento({ ...evento, dal, al });
}

// Nel modulo del ricordo: l'evento e il luogo.
//
// Evento: un ricordo nuovo in un giorno con un evento solo nasce collegato (Simone lo toglie se
// non c'entra); con più eventi li propone; si sceglie col solito pannello. `evento: id` nel post.
// Luogo: un testo, con i suggerimenti presi da ricordi ed eventi; per un ricordo nuovo parte dal
// luogo "di solito" scelto in Impostazioni (`impostazioniGruppi.luogo`, nei dati e non nel
// codice). Se il ricordo è collegato a un evento e il luogo è scritto o cambiato apposta, al
// salvataggio entra anche tra i luoghi dell'evento. Un ricordo nuovo collegato a un evento parte
// dal primo luogo dell'evento invece che da quello di solito.
let formEvento = '';
function disegnaEventoModulo() {
  const data = $('campo-data').value || oggi();
  const evento = formEvento ? eventoDi(formEvento) : null;
  const scegli = () => apriSceltaEvento({ data, attuale: formEvento, scegli: (e) => { formEvento = e ? e.id : ''; disegnaEventoModulo(); salvaBozza(); } });
  const proposti = evento ? [] : eventiDel(data);
  $('evento-modulo').replaceChildren(
    evento ? el('span', { className: 'chip attivo chip-con-x' },
      el('button', { type: 'button', textContent: '🗓️ ' + evento.nome, onclick: scegli }),
      el('button', { type: 'button', textContent: '×', ariaLabel: 'Togli l\'evento', onclick: togliEventoModulo })) : '',
    ...proposti.map((p) => el('button', { type: 'button', className: 'chip chip-nuova', textContent: '🗓️ ' + p.nome + '?', onclick: () => { formEvento = p.id; disegnaEventoModulo(); salvaBozza(); } })),
    evento ? '' : el('button', { type: 'button', className: 'chip chip-aggiungi', textContent: proposti.length ? 'Un altro…' : '+ Collega a un evento', onclick: scegli }));
}

// Togliendo l'evento da un ricordo nuovo, il luogo preso dall'evento (se non è stato toccato)
// torna quello di solito.
function togliEventoModulo() {
  if (!inModifica && $('campo-luogo').value === luogoIniziale) {
    $('campo-luogo').value = luogoDiSolito();
    luogoIniziale = $('campo-luogo').value;
  }
  formEvento = '';
  disegnaEventoModulo();
  disegnaLuogoModulo();
  salvaBozza();
}

const luogoDiSolito = () => (impostazioniGruppi && impostazioniGruppi.luogo) || '';
const tuttiILuoghiUsati = () => [...new Set([...posts.map((p) => p.luogo).filter(Boolean), ...eventi.flatMap((e) => e.luoghi), luogoDiSolito()].filter(Boolean))];
let luogoIniziale = ''; // quello che c'era aprendo il modulo: se resta quello, non si aggiunge all'evento
function disegnaLuogoModulo() {
  const scritto = $('campo-luogo').value.trim().toLowerCase();
  $('luogo-proposti').replaceChildren(...tuttiILuoghiUsati()
    .filter((l) => l.toLowerCase() !== scritto && (!scritto || l.toLowerCase().includes(scritto)))
    .slice(0, 5)
    .map((l) => el('button', { type: 'button', className: 'chip', textContent: '📍 ' + l, onclick: () => { $('campo-luogo').value = l; disegnaLuogoModulo(); salvaBozza(); } })));
}

// ---------------------------------------------------------------------------
// Diario (la griglia dei ricordi)
// ---------------------------------------------------------------------------

function disegnaFiltri() {
  const tags = tuttiITags();
  const chip = (etichetta, valore) => el('button', {
    className: 'chip' + (filtroTag === valore ? ' attivo' : ''),
    textContent: etichetta,
    onclick: () => { filtroTag = valore; disegnaFiltri(); disegnaTimeline(); },
  });
  $('filtri').replaceChildren(...(tags.length ? [chip('Tutti', null), ...tags.map((t) => chip(t, t))] : []));
}

// Il Diario è una griglia come un profilo di Instagram: un quadrato per ricordo, dal più nuovo.
// Un ricordo con le foto mostra la prima (con un segno se sono di più), uno senza l'inizio del
// testo. Un righino col mese separa i mesi. Toccando un quadrato il ricordo si apre (apriRicordo).
const nFotoPost = (n) => (n === 1 ? '1 foto' : n + ' foto');

// Il Diario ha tre viste, come le schede di un profilo: il calendario, la griglia dei ricordi e
// l'anello dell'anno (la Timeline). Si passa dall'una all'altra col selettore sotto i numeri o con uno swipe.
const VISTE_DIARIO = ['calendario', 'griglia', 'anello']; // nell'ordine delle schede
let vistaDiario = 'griglia';

function disegnaTimeline() {
  urlTimeline.forEach((u) => URL.revokeObjectURL(u));
  urlTimeline = [];

  const visibili = filtroTag ? posts.filter((p) => p.tags.includes(filtroTag)) : posts;
  const foto = visibili.reduce((n, p) => n + p.foto.length, 0);
  const numero = (n, cosa) => el('div', { className: 'profilo-numero' }, el('strong', { textContent: String(n) }), el('span', { textContent: cosa }));
  const scheda = (vista, icona, nome) => el('button', {
    type: 'button',
    className: 'scheda-diario' + (vistaDiario === vista ? ' attiva' : ''),
    ariaLabel: nome,
    ariaPressed: String(vistaDiario === vista),
    onclick: () => cambiaVistaDiario(vista),
  }, el('span', { className: 'scheda-icona', textContent: icona }), el('span', { textContent: nome }));

  $('timeline').replaceChildren(
    el('div', { className: 'profilo' },
      numero(visibili.length, visibili.length === 1 ? 'ricordo' : 'ricordi'),
      numero(foto, 'foto'),
      numero(eventi.length, eventi.length === 1 ? 'evento' : 'eventi')),
    el('div', { className: 'schede-diario' }, scheda('calendario', '▤', 'Calendario'), scheda('griglia', '▦', 'Ricordi'), scheda('anello', '◎', 'Timeline')),
    vistaDiario === 'anello' ? disegnaContenitoreAnello() : vistaDiario === 'calendario' ? disegnaCalendario() : disegnaGriglia(visibili));
  if (vistaDiario === 'anello') requestAnimationFrame(disegnaAnello);
}

function cambiaVistaDiario(vista) {
  if (vista === vistaDiario) return;
  const avanti = VISTE_DIARIO.indexOf(vista) > VISTE_DIARIO.indexOf(vistaDiario);
  vistaDiario = vista;
  $('filtri').hidden = paginaAttuale !== 'diario' || vista !== 'griglia'; // i tag valgono per i ricordi
  disegnaTimeline();
  calendarioInFondo();
  const pagina = $('timeline');
  pagina.classList.remove('entra-da-destra', 'entra-da-sinistra');
  void pagina.offsetWidth;
  pagina.classList.add(avanti ? 'entra-da-destra' : 'entra-da-sinistra');
}

function disegnaGriglia(visibili) {
  if (!visibili.length) return el('p', { className: 'vuoto', textContent: 'Ancora nessun ricordo. Tocca + per scrivere il primo.' });
  const griglia = el('div', { className: 'griglia-diario' });
  let mese = '';
  let giornoPrima = '';
  for (const post of visibili) {
    if (post.data.slice(0, 7) !== mese) {
      mese = post.data.slice(0, 7);
      griglia.append(el('h2', { className: 'griglia-mese', textContent: new Date(post.data + 'T00:00').toLocaleDateString('it-IT', { month: 'long', year: 'numeric' }) }));
    }
    const casella = casellaRicordo(post);
    if (post.data !== giornoPrima) casella.classList.add('primo-del-giorno'); // il primo quadrato di ogni giorno
    giornoPrima = post.data;
    griglia.append(casella);
  }
  return griglia;
}

// ---------------------------------------------------------------------------
// La Timeline: l'anello dell'anno, che in realtà è una spirale
//
// Come Simone vede l'anno (una sinestesia): un anello piatto che gira in senso orario. Il 17
// dicembre 2026 Simone ha tolto il filo e le viste che cambiavano coi mesi, per avere una cosa
// sola e semplice: si sta al centro e si guarda in fuori, un po' dall'alto, il giorno su cui si
// è; i giorni prima e dopo si vedono di lato. Scorrendo è l'anello a girare sotto, e il giorno
// scelto resta sempre davanti.
// Il tempo non ricomincia a gennaio: gli anni sono i giri di una spirale (i più vecchi più in
// basso), quindi accanto a gennaio 2026 c'è dicembre 2025. Si vede solo il pezzo intorno al
// giorno scelto; il resto sta alle spalle, dove non si disegna niente. Per questo un anno non
// deve per forza fare un giro solo: con i mesi tutti lunghi come luglio e agosto (scelta di
// Simone) un anno fa quasi due giri, e non si nota.
// Col dito: di lato si scorrono i giorni (l'anello segue il dito); col dito in su si scende
// allo stesso giorno dell'anno prima, in giù si sale a quello dopo. Durante il salto la vista
// si alza, il giro di prima scorre via e sfuma mentre arriva l'altro. Da fermi la vista si
// avvicina al giorno.
// Tutti i numeri della vista li regola Simone dall'app ("Regola la vista", sotto l'anello):
// stanno in `impostazioniGruppi.anello`, e mancando valgono quelli di ANELLO_BASE.
// Disegnato in 3D su un canvas, a mano: una telecamera ferma che guarda in avanti (angolo 0),
// una proiezione in prospettiva, i pezzi dal più lontano al più vicino.
// ---------------------------------------------------------------------------

const ANELLO_BASE = {
  mesi: 'uguali', // 'uguali' (tutti lunghi `gradiMese`) o 'sinestesia' (le proporzioni di ANELLO_MESI)
  gradiMese: 54, // quanto è lungo un mese quando sono uguali (54 = come luglio)
  alto: 0.9, // quanto sta in alto l'occhio sopra l'anello
  indietro: 0.35, // quanto sta dietro il centro l'occhio
  guarda: 0.7, // il punto guardato, a che distanza dal centro (1 = il bordo di fuori)
  fuoco: 0.86, // quanto è grande tutto (l'obiettivo della telecamera)
  spalle: 105, // oltre quanti gradi dal giorno scelto non si disegna
  passo: 0.12, // quanto sale la spirale in un anno
  verso: -1, // -1: l'anello segue il dito; 1: al contrario
  pixelGiorno: 4, // quanto trascinare per un giorno
  pixelAnno: 220, // quanto trascinare per un anno
  salto: 0.9, // di quanto si allontanano i giri durante il salto
  alzataAlto: 0.9, // durante il salto: di quanto si alza l'occhio
  alzataIndietro: 0.25, // durante il salto: di quanto arretra
  alzataGiri: 2.2, // durante il salto: fin dove si vedono gli altri giri (in anni)
  zoomGiorni: 14, // da fermi: quanti giorni prima e dopo riempiono la larghezza
  zoomMassimo: 40, // da fermi: al massimo quante volte più grande (1 = niente zoom)
};
// Le regole che si cambiano dall'app: nome, e per i numeri il minimo, il massimo e il passo.
const REGOLE_ANELLO = [
  { titolo: 'Mesi' },
  { chiave: 'mesi', nome: 'Lunghezza dei mesi', scelte: { uguali: 'Tutti uguali', sinestesia: 'Come li vedo (gennaio-maggio stretti)' } },
  { chiave: 'gradiMese', nome: 'Quanto è lungo un mese (se uguali)', min: 20, max: 90, passo: 1 },
  { chiave: 'passo', nome: 'Quanto sale la spirale in un anno', min: 0, max: 0.6, passo: 0.01 },
  { titolo: 'Visuale' },
  { chiave: 'alto', nome: 'Altezza dell\'occhio', min: 0.1, max: 2.5, passo: 0.05 },
  { chiave: 'indietro', nome: 'Occhio dietro il centro', min: 0, max: 1.5, passo: 0.05 },
  { chiave: 'guarda', nome: 'Punto guardato (lontananza)', min: 0.2, max: 1.5, passo: 0.05 },
  { chiave: 'fuoco', nome: 'Grandezza', min: 0.4, max: 2, passo: 0.02 },
  { chiave: 'spalle', nome: 'Quanto si vede ai lati (gradi)', min: 40, max: 175, passo: 5 },
  { titolo: 'Da fermi' },
  { chiave: 'zoomGiorni', nome: 'Giorni prima e dopo da vedere', min: 2, max: 60, passo: 1 },
  { chiave: 'zoomMassimo', nome: 'Zoom massimo (1 = niente zoom)', min: 1, max: 40, passo: 1 },
  { titolo: 'Salto tra gli anni' },
  { chiave: 'salto', nome: 'Distanza tra i giri', min: 0.2, max: 2.5, passo: 0.05 },
  { chiave: 'alzataAlto', nome: 'Quanto si alza la vista', min: 0, max: 2.5, passo: 0.05 },
  { chiave: 'alzataIndietro', nome: 'Quanto arretra la vista', min: 0, max: 1.5, passo: 0.05 },
  { chiave: 'alzataGiri', nome: 'Quanti giri si vedono', min: 1, max: 4, passo: 0.1 },
  { titolo: 'Dito' },
  { chiave: 'verso', nome: 'Di lato', scelte: { '-1': 'L\'anello segue il dito', 1: 'Al contrario' } },
  { chiave: 'pixelGiorno', nome: 'Trascinamento per un giorno (pixel)', min: 1, max: 20, passo: 0.5 },
  { chiave: 'pixelAnno', nome: 'Trascinamento per un anno (pixel)', min: 60, max: 600, passo: 10 },
];
const regoleAnello = () => ({ ...ANELLO_BASE, ...((impostazioniGruppi && impostazioniGruppi.anello) || {}) });

// Le proporzioni della sinestesia: gennaio-maggio stretti, giugno-agosto larghi (si sommano a 1).
const ANELLO_MESI = [0.034, 0.034, 0.034, 0.034, 0.034, 0.14, 0.15, 0.18, 0.09, 0.09, 0.09, 0.09];
const ANELLO_RAGGI = { dentro: 0.62, fuori: 1, eventi: 0.81 };
// Il colore di ogni mese (tinta HSL): inverno blu, primavera verde, estate oro, autunno rosso.
const ANELLO_TINTE = [215, 200, 150, 125, 95, 50, 40, 30, 18, 8, 330, 250];
const NOMI_MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

let anelloData = null; // il giorno su cui si è, 'AAAA-MM-GG'; null = oggi
let anelloSalto = 0; // durante un salto tra gli anni, a che punto si è (in anni, 0 = arrivati)
let anelloDito = null; // il trascinamento in corso: { x, y, data, verso: 'giorni' | 'anni' }
let anelloCorsa = 0; // l'animazione in corso
let anelloRitardo = 0; // quanti gradi manca la vista per arrivare al giorno (si scorre piano)
let anelloAlzata = 0; // quanto è alzata la vista: 1 durante un salto, 0 da ferma
let anelloZoom = 0; // quanto è avvicinata la vista: 1 da fermi, 0 mentre si trascina

const giorniDelMese = (anno, mese) => new Date(anno, mese + 1, 0).getDate();
// Quanti gradi prende ogni mese, e un anno intero.
function larghezzeMesi() {
  const r = regoleAnello();
  return r.mesi === 'sinestesia' ? ANELLO_MESI.map((p) => p * 360) : ANELLO_MESI.map(() => r.gradiMese);
}
// Da una data alla sua posizione sulla spirale srotolata, in gradi contati da un anno di
// riferimento: due date si confrontano sottraendo le loro posizioni.
function angoloSullaSpirale(data, anno, larghezze = larghezzeMesi()) {
  const [a, mese, giorno] = data.split('-').map(Number);
  const giro = larghezze.reduce((x, y) => x + y, 0);
  const prima = larghezze.slice(0, mese - 1).reduce((x, y) => x + y, 0);
  return giro * (a - anno) + prima + larghezze[mese - 1] * ((giorno - 0.5) / giorniDelMese(a, mese - 1));
}
// Un punto: x a destra, y in alto, z verso chi guarda dall'alto. 0 gradi = davanti.
function puntoAnello(gradi, raggio, altezza = 0) {
  const a = (gradi * Math.PI) / 180;
  return [Math.sin(a) * raggio, altezza, -Math.cos(a) * raggio];
}
// Lo stesso giorno in un altro anno (il 29 febbraio diventa il 28).
function stessoGiornoNel(data, anno) {
  const [mese, giorno] = [Number(data.slice(5, 7)), Number(data.slice(8))];
  return dataDa(anno, mese - 1, Math.min(giorno, giorniDelMese(anno, mese - 1)));
}
function piuGiorni(data, giorni) {
  const d = new Date(data + 'T00:00');
  d.setDate(d.getDate() + giorni);
  return dataDa(d.getFullYear(), d.getMonth(), d.getDate());
}
// Si cambia giorno: la vista ci arriva piano, partendo da dov'era.
function vaiAlGiornoAnello(data) {
  const prima = anelloData || oggi();
  if (data === prima) return;
  const anno = Number(prima.slice(0, 4));
  anelloRitardo += angoloSullaSpirale(data, anno) - angoloSullaSpirale(prima, anno);
  anelloData = data;
}

function disegnaContenitoreAnello() {
  const data = anelloData || oggi();
  const tela = el('canvas', { id: 'anello', className: 'anello-tela' });
  tela.addEventListener('pointerdown', (e) => {
    anelloDito = { x: e.clientX, y: e.clientY, data: anelloData || oggi(), salto: anelloSalto, verso: null };
    tela.setPointerCapture(e.pointerId);
  });
  tela.addEventListener('pointermove', (e) => {
    const dito = anelloDito;
    if (!dito || dito.ruota) return; // il trackpad non è un dito: il mouse che passa non conta
    const r = regoleAnello();
    const [dx, dy] = [e.clientX - dito.x, e.clientY - dito.y];
    // Il verso si decide all'inizio: o i giorni o gli anni, mai tutti e due insieme.
    if (!dito.verso) {
      if (Math.hypot(dx, dy) < 8) return;
      dito.verso = Math.abs(dx) > Math.abs(dy) ? 'giorni' : 'anni';
    }
    if (dito.verso === 'giorni') {
      vaiAlGiornoAnello(piuGiorni(dito.data, Math.round((r.verso * dx) / r.pixelGiorno)));
    } else {
      // Il dito in su fa scendere nella spirale, verso gli anni prima. Il giorno resta quello di
      // partenza finché non si lascia: il salto dice solo quanti anni più in là si sta guardando.
      anelloSalto = dito.salto + dy / r.pixelAnno;
    }
    aggiornaAnello();
  });
  const lascia = (e) => {
    if (anelloDito && !anelloDito.verso && e.type === 'pointerup') toccaAnello(e);
    chiudiSaltoAnello();
  };
  tela.addEventListener('pointerup', lascia);
  tela.addEventListener('pointercancel', lascia);
  // Sul Mac, con due dita sul trackpad (o la rotella): di lato i giorni, in su e in giù gli anni.
  let ruota = null;
  tela.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = regoleAnello();
    if (!ruota) {
      ruota = { x: 0, data: anelloData || oggi(), verso: Math.abs(e.deltaX) > Math.abs(e.deltaY) ? 'giorni' : 'anni' };
      anelloDito = { verso: ruota.verso, ruota: true };
    }
    if (ruota.verso === 'giorni') {
      ruota.x += e.deltaX;
      vaiAlGiornoAnello(piuGiorni(ruota.data, -Math.round((r.verso * ruota.x) / r.pixelGiorno)));
    } else {
      anelloSalto -= e.deltaY / r.pixelAnno;
    }
    clearTimeout(ruota.fine);
    ruota.fine = setTimeout(() => { ruota = null; chiudiSaltoAnello(); }, 200);
    aggiornaAnello();
  }, { passive: false });
  // Lo swipe del Diario non deve scattare mentre si gira l'anello.
  tela.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
  tela.addEventListener('touchend', (e) => e.stopPropagation(), { passive: true });
  return el('div', { className: 'anello' + (regoleAnelloAperte ? ' regolando' : '') },
    el('div', { className: 'anello-testa' },
      el('strong', { id: 'anello-giorno', textContent: dataLeggibile(data) }),
      el('button', { type: 'button', className: 'chip', textContent: 'Oggi', onclick: () => { vaiAlGiornoAnello(oggi()); anelloData = null; anelloSalto = 0; aggiornaAnello(); } })),
    tela,
    el('p', { className: 'nota anello-nota', textContent: 'Trascina di lato per far girare i giorni, in su o in giù per saltare agli altri anni. Tocca un evento per aprirlo.' }),
    disegnaRegoleAnello());
}

// "Regola la vista": un cursore (o una tendina) per ogni numero di REGOLE_ANELLO. L'anello si
// ridisegna mentre si muove il cursore; si salva quando lo si lascia.
let regoleAnelloAperte = false;
function disegnaRegoleAnello() {
  const r = regoleAnello();
  const cambia = (chiave, valore, salva) => {
    const nuove = { ...((impostazioniGruppi && impostazioniGruppi.anello) || {}), [chiave]: valore };
    if (salva) salvaImpostazioni({ anello: nuove }, false);
    else impostazioniGruppi = { ...impostazioniGruppi, anello: nuove };
    aggiornaAnello();
  };
  const righe = REGOLE_ANELLO.map((regola) => {
    if (regola.titolo) return el('h3', { className: 'regole-titolo', textContent: regola.titolo });
    if (regola.scelte) {
      const tendina = el('select', { onchange: () => cambia(regola.chiave, typeof ANELLO_BASE[regola.chiave] === 'number' ? Number(tendina.value) : tendina.value, true) },
        ...Object.entries(regola.scelte).map(([valore, nome]) => el('option', { value: valore, textContent: nome, selected: String(r[regola.chiave]) === valore })));
      return el('label', { className: 'regola' }, el('span', { textContent: regola.nome }), tendina);
    }
    const numero = el('output', { textContent: String(r[regola.chiave]) });
    const cursore = el('input', { type: 'range', min: regola.min, max: regola.max, step: regola.passo, value: r[regola.chiave] });
    cursore.addEventListener('input', () => { numero.textContent = cursore.value; cambia(regola.chiave, Number(cursore.value), false); });
    cursore.addEventListener('change', () => cambia(regola.chiave, Number(cursore.value), true));
    return el('label', { className: 'regola' }, el('span', { textContent: regola.nome }, ' ', numero), cursore);
  });
  // Col pannello aperto l'anello resta fermo in cima (sotto la testata) mentre si scorrono i
  // cursori, così si vede subito cosa cambia.
  const fissaAnello = () => {
    const contenitore = pannello.closest('.anello');
    if (!contenitore) return;
    contenitore.classList.toggle('regolando', pannello.open);
    contenitore.style.setProperty('--sopra', (document.querySelector('.testata')?.offsetHeight || 0) + 'px');
    aggiornaAnello();
  };
  const pannello = el('details', { className: 'regole-anello', open: regoleAnelloAperte, ontoggle: () => { regoleAnelloAperte = pannello.open; fissaAnello(); } },
    el('summary', { textContent: '⚙️ Regola la vista' }),
    ...righe,
    el('button', {
      type: 'button',
      className: 'btn-secondario',
      textContent: 'Rimetti come all\'inizio',
      onclick: () => { if (confirm('Rimettere tutti i numeri della vista come all\'inizio?')) { salvaImpostazioni({ anello: {} }, false); disegnaTimeline(); } },
    }));
  return pannello;
}

// Finito un salto si arriva sull'anno più vicino, e da lì il resto del salto si chiude da solo.
function chiudiSaltoAnello() {
  const anni = Math.round(anelloSalto);
  if (anni) {
    const data = anelloData || oggi();
    anelloData = stessoGiornoNel(data, Number(data.slice(0, 4)) + anni); // senza girare la vista
    anelloSalto -= anni;
  }
  anelloDito = null;
  aggiornaAnello();
}

// Il giorno che si sta guardando: durante un salto, lo stesso giorno dell'anno più vicino.
function giornoGuardato() {
  const data = anelloData || oggi();
  const anni = Math.round(anelloSalto);
  return anni ? stessoGiornoNel(data, Number(data.slice(0, 4)) + anni) : data;
}

function aggiornaAnello() {
  if ($('anello-giorno')) $('anello-giorno').textContent = dataLeggibile(giornoGuardato());
  cancelAnimationFrame(anelloCorsa);
  anelloCorsa = requestAnimationFrame(disegnaAnello);
}

// Le proiezioni dell'ultimo disegno, per capire cosa si tocca.
let anelloToccabili = [];
function toccaAnello(e) {
  const r = e.target.getBoundingClientRect();
  const [x, y] = [e.clientX - r.left, e.clientY - r.top];
  const vicino = anelloToccabili.map((t) => ({ ...t, d: Math.hypot(t.x - x, t.y - y) })).sort((a, b) => a.d - b.d)[0];
  if (vicino && vicino.d < 26) apriSchedaEvento(vicino.evento);
}

function disegnaAnello() {
  const tela = $('anello');
  if (!tela || !tela.isConnected) return;
  // Per sicurezza: una data rotta riporta a oggi invece di far sparire tutto.
  if (anelloData && Number.isNaN(new Date(anelloData + 'T00:00').getTime())) { anelloData = null; anelloSalto = 0; }
  if (!Number.isFinite(anelloSalto)) anelloSalto = 0;
  if (!Number.isFinite(anelloRitardo)) anelloRitardo = 0;
  if ($('anello-giorno')) $('anello-giorno').textContent = dataLeggibile(giornoGuardato());
  const r = regoleAnello();
  const larghezze = larghezzeMesi();
  const data = anelloData || oggi();
  const larga = tela.clientWidth;
  const alta = tela.clientHeight;
  const densita = window.devicePixelRatio || 1;
  if (tela.width !== Math.round(larga * densita) || tela.height !== Math.round(alta * densita)) { tela.width = Math.round(larga * densita); tela.height = Math.round(alta * densita); }
  const c = tela.getContext('2d');
  c.setTransform(densita, 0, 0, densita, 0, 0);
  c.clearRect(0, 0, larga, alta);

  // Le cose che si muovono piano verso dove devono arrivare: il salto tra gli anni (quando non lo
  // si tira col dito), la vista che gira verso il giorno, l'alzata durante il salto e lo zoom.
  if (!anelloDito || anelloDito.verso !== 'anni') anelloSalto = Math.abs(anelloSalto) < 0.002 ? 0 : anelloSalto * 0.84;
  anelloRitardo = Math.abs(anelloRitardo) < 0.05 ? 0 : anelloRitardo * 0.75;
  const inSalto = (anelloDito && anelloDito.verso === 'anni') || Math.abs(anelloSalto) > 0.15;
  anelloAlzata += ((inSalto ? 1 : 0) - anelloAlzata) * (inSalto ? 0.2 : 0.12);
  if (anelloAlzata < 0.002) anelloAlzata = 0;
  const fermo = !anelloDito && Math.abs(anelloSalto) < 0.01;
  anelloZoom += ((fermo ? 1 : 0) - anelloZoom) * (fermo ? 0.1 : 0.3);
  if (Math.abs((fermo ? 1 : 0) - anelloZoom) < 0.002) anelloZoom = fermo ? 1 : 0;
  const ancora = anelloSalto !== 0 || anelloRitardo !== 0 || anelloAlzata !== 0 || anelloZoom !== (fermo ? 1 : 0);

  // La telecamera, ferma, guarda in avanti (verso l'angolo 0); è l'anello a girare.
  const meno = (a, b) => a.map((v, i) => v - b[i]);
  const per = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unita = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };
  const punto = (a, b) => a.reduce((t, v, i) => t + v * b[i], 0);
  const occhio = puntoAnello(180, r.indietro + anelloAlzata * r.alzataIndietro, r.alto + anelloAlzata * r.alzataAlto);
  const avanti = unita(meno(puntoAnello(0, r.guarda), occhio));
  const destra = unita(per(avanti, [0, 1, 0]));
  const sopra = per(destra, avanti);
  const fuoco = Math.min(larga, alta) * r.fuoco;
  const scuro = matchMedia('(prefers-color-scheme: dark)').matches;
  const proiettaLargo = (p) => {
    const v = meno(p, occhio);
    const z = punto(v, avanti);
    return z < 0.03 ? null : { x: larga / 2 + (punto(v, destra) / z) * fuoco, y: alta / 2 - (punto(v, sopra) / z) * fuoco, z };
  };

  // Lo zoom: si ingrandisce intorno al giorno, che intanto va verso il centro. Quanto, dipende da
  // quanto sono larghi sullo schermo i giorni prima e dopo.
  const anno = Number(data.slice(0, 4));
  const gradiGiorno = angoloSullaSpirale(data, anno, larghezze);
  const quiLargo = proiettaLargo(puntoAnello(0, ANELLO_RAGGI.eventi));
  const [primaLargo, dopoLargo] = [-1, 1].map((v) => proiettaLargo(puntoAnello(angoloSullaSpirale(piuGiorni(data, v * r.zoomGiorni), anno, larghezze) - gradiGiorno, ANELLO_RAGGI.eventi)));
  // Ma senza mai "entrare" nell'anello: tutta la larghezza dell'anello (dal bordo di dentro a
  // quello di fuori) e tutto il mese del giorno devono restare sullo schermo.
  const [dentroLargo, fuoriLargo] = [ANELLO_RAGGI.dentro, ANELLO_RAGGI.fuori].map((raggio) => proiettaLargo(puntoAnello(0, raggio)));
  const [mese, annoMese] = [Number(data.slice(5, 7)) - 1, anno];
  const [inizioMese, fineMese] = [dataDa(annoMese, mese, 1), dataDa(annoMese, mese, giorniDelMese(annoMese, mese))]
    .map((giorno) => proiettaLargo(puntoAnello(angoloSullaSpirale(giorno, anno, larghezze) - gradiGiorno, ANELLO_RAGGI.eventi)));
  const limiti = [r.zoomMassimo];
  if (primaLargo && dopoLargo) limiti.push(larga / Math.max(1, Math.abs(dopoLargo.x - primaLargo.x)));
  if (dentroLargo && fuoriLargo) limiti.push((alta * 0.6) / Math.max(1, Math.abs(dentroLargo.y - fuoriLargo.y)));
  if (inizioMese && fineMese) limiti.push((larga * 0.95) / Math.max(1, Math.abs(fineMese.x - inizioMese.x)));
  const quanto = quiLargo ? Math.max(1, Math.min(...limiti)) : 1;
  const ingrandisci = 1 + (quanto - 1) * anelloZoom;
  const perno = quiLargo || { x: larga / 2, y: alta / 2 };
  const verso = { x: perno.x + (larga / 2 - perno.x) * anelloZoom, y: perno.y + (alta * 0.55 - perno.y) * anelloZoom };

  // I giri da disegnare: quello del giorno e, durante un salto, quelli accanto. Ognuno è spostato
  // in su o in giù sullo schermo (i più vecchi in basso) e sfuma allontanandosi.
  const giri = [];
  const largo = 1 + anelloAlzata * (r.alzataGiri - 1);
  for (let anni = Math.floor(anelloSalto) - 4; anni <= Math.ceil(anelloSalto) + 4; anni++) {
    const scarto = anelloSalto - anni; // > 0: giro più vecchio di quello guardato, sta sotto
    const visibile = Math.abs(scarto) < largo ? Math.cos((scarto * Math.PI) / 2 / largo) ** 2 : 0;
    if (visibile > 0.02) giri.push({ centro: stessoGiornoNel(data, anno + anni), scarto, visibile });
  }
  giri.sort((a, b) => a.visibile - b.visibile); // il più sfumato sotto
  anelloToccabili = [];
  for (const { centro, scarto, visibile } of giri) {
    const su = sopra.map((v) => -v * scarto * r.salto);
    // Quello che sta alle spalle di chi guarda non si disegna (guardando in giù finirebbe in basso).
    const proietta = (p, sempre) => {
      const gradi = (Math.atan2(p[0], -p[2]) * 180) / Math.PI;
      if (!sempre && Math.abs(gradi) > r.spalle) return null;
      const v = meno(p.map((x, i) => x + su[i]), occhio);
      const z = punto(v, avanti);
      if (z < 0.03) return null; // dietro la telecamera
      const [x, y] = [larga / 2 + (punto(v, destra) / z) * fuoco, alta / 2 - (punto(v, sopra) / z) * fuoco];
      return { x: verso.x + (x - perno.x) * ingrandisci, y: verso.y + (y - perno.y) * ingrandisci, z };
    };
    c.globalAlpha = visibile;
    disegnaGiro(c, proietta, centro, scuro, { larga, larghezze, toccabile: visibile > 0.5, giorni: scarto === 0 ? anelloZoom : 0 });
  }
  c.globalAlpha = 1;
  if (ancora || (anelloDito && anelloDito.verso === 'anni')) anelloCorsa = requestAnimationFrame(disegnaAnello);
}

// Un giro della spirale intorno a un giorno (`centro`), che sta davanti a chi guarda: i mesi,
// gli eventi, l'anno, il segnalino del giorno e, da vicino, i giorni.
function disegnaGiro(c, proietta, centro, scuro, { larga, larghezze, toccabile, giorni }) {
  const r = regoleAnello();
  const anno = Number(centro.slice(0, 4));
  const giro = larghezze.reduce((x, y) => x + y, 0);
  const gradiCentro = angoloSullaSpirale(centro, anno, larghezze);
  const sullaSpirale = (data) => angoloSullaSpirale(data, anno, larghezze);
  // Un punto del giro: i gradi contano dalla spirale srotolata; sullo schermo il centro sta
  // davanti (meno quanto manca ancora alla vista per arrivarci), e un punto più indietro nel
  // tempo sta un po' più in basso.
  const sulGiro = (gradi, raggio, sopra = 0) => puntoAnello(gradi - gradiCentro + anelloRitardo, raggio, ((gradi - gradiCentro) / giro) * r.passo + sopra);
  const nelGiro = (gradi) => Math.abs(gradi - gradiCentro + anelloRitardo) <= 180;

  // I mesi vicini: quelli dell'anno prima, di questo e del dopo che cadono a meno di mezzo giro.
  const visti = [];
  for (const anni of [-1, 0, 1]) {
    let gradi = giro * anni;
    larghezze.forEach((larghezza, mese) => {
      const m = { anno: anno + anni, mese, da: gradi, a: gradi + larghezza };
      if (nelGiro(m.da) || nelGiro(m.a)) visti.push(m);
      gradi += larghezza;
    });
  }

  // I pezzi: ogni mese tagliato in fette sottili, disegnate dalla più lontana.
  const pezzi = [];
  for (const { mese, da, a } of visti) {
    const fette = Math.max(2, Math.ceil((a - da) / 3));
    for (let f = 0; f < fette; f++) {
      const [g1, g2] = [da + ((a - da) * f) / fette, da + ((a - da) * (f + 1)) / fette];
      const proiettati = [sulGiro(g1, ANELLO_RAGGI.dentro), sulGiro(g1, ANELLO_RAGGI.fuori), sulGiro(g2, ANELLO_RAGGI.fuori), sulGiro(g2, ANELLO_RAGGI.dentro)].map((p) => proietta(p));
      if (proiettati.some((p) => !p)) continue;
      pezzi.push({ proiettati, z: proiettati.reduce((t, p) => t + p.z, 0) / 4, mese });
    }
  }
  pezzi.sort((a, b) => b.z - a.z);
  for (const { proiettati, mese } of pezzi) {
    c.beginPath();
    proiettati.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
    c.closePath();
    c.fillStyle = `hsl(${ANELLO_TINTE[mese]} 70% ${scuro ? 42 : 72}%)`;
    c.fill();
    c.strokeStyle = c.fillStyle;
    c.lineWidth = 1;
    c.stroke();
  }

  // L'anno del giorno, oltre l'anello, davanti a chi guarda.
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  const davanti = proietta(sulGiro(gradiCentro, ANELLO_RAGGI.fuori + 0.3, 0.3), true);
  if (davanti) {
    c.font = `800 ${Math.max(18, Math.min(34, 70 / davanti.z))}px -apple-system, system-ui, sans-serif`;
    c.fillStyle = scuro ? 'rgba(233,227,255,0.55)' : 'rgba(42,32,80,0.35)';
    c.fillText(String(anno), davanti.x, davanti.y);
  }

  // I confini dei mesi e i loro nomi (gennaio con l'anno e un confine più spesso).
  for (const { anno: delMese, mese, da, a } of visti) {
    const [p, q] = [proietta(sulGiro(da, ANELLO_RAGGI.dentro, 0.002)), proietta(sulGiro(da, ANELLO_RAGGI.fuori, 0.002))];
    if (p && q) {
      c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(q.x, q.y);
      c.strokeStyle = scuro ? 'rgba(255,255,255,0.55)' : 'rgba(40,20,80,0.45)';
      c.lineWidth = mese === 0 ? 3 : 1.5; c.stroke();
    }
    const nome = proietta(sulGiro((da + a) / 2, ANELLO_RAGGI.fuori + 0.1));
    if (nome && nome.z < 6) {
      c.font = `700 ${Math.max(9, Math.min(15, 30 / nome.z))}px -apple-system, system-ui, sans-serif`;
      c.fillStyle = scuro ? '#e9e3ff' : '#2a2050';
      c.fillText(NOMI_MESI[mese] + (mese === 0 ? ' ' + delMese : ''), nome.x, nome.y);
    }
  }

  // Da vicino, i giorni: una riga da un bordo all'altro dell'anello e il numero appena dentro,
  // se c'è spazio per scriverlo (il primo del mese col nome del mese).
  if (giorni > 0.05) {
    c.save();
    c.globalAlpha *= giorni;
    const numeri = []; // dove sono già scritti, per non sovrapporli
    for (const n of [0, ...Array.from({ length: 40 }, (_, i) => [i + 1, -(i + 1)]).flat()]) { // dal giorno scelto in fuori
      const giorno = piuGiorni(centro, n);
      const g = sullaSpirale(giorno);
      // La riga sta al confine tra un giorno e il successivo, il numero a metà del giorno.
      const confine = (g + sullaSpirale(piuGiorni(giorno, 1))) / 2;
      const [p, q] = [proietta(sulGiro(confine, ANELLO_RAGGI.dentro, 0.003)), proietta(sulGiro(confine, ANELLO_RAGGI.fuori, 0.003))];
      if (p && q) {
        c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(q.x, q.y);
        c.strokeStyle = scuro ? 'rgba(255,255,255,0.55)' : 'rgba(40,20,80,0.4)';
        c.lineWidth = 1.2; c.stroke();
      }
      const numero = proietta(sulGiro(g, ANELLO_RAGGI.dentro - 0.05));
      if (!numero) continue;
      const [, m, d] = giorno.split('-').map(Number);
      c.font = `${n === 0 ? 800 : 600} 11px -apple-system, system-ui, sans-serif`;
      const testo = d === 1 ? '1 ' + NOMI_MESI[m - 1] : String(d);
      const w = c.measureText(testo).width;
      const box = { x: numero.x - w / 2 - 3, y: numero.y - 7, w: w + 6, h: 14 };
      const tocca = (o) => box.x < o.x + o.w && o.x < box.x + box.w && box.y < o.y + o.h && o.y < box.y + box.h;
      if (!numeri.some(tocca)) {
        c.fillStyle = scuro ? '#e9e3ff' : '#2a2050';
        c.fillText(testo, numero.x, numero.y);
        numeri.push(box);
      }
    }
    c.restore();
  }

  // Gli eventi vicini: un arco dal primo all'ultimo giorno, e il nome.
  const scritte = []; // le scritte da mettere dopo, se non si sovrappongono
  const lontano = (e) => Math.abs(sullaSpirale(e.dal) - gradiCentro);
  for (const evento of [...eventi].sort((a, b) => lontano(a) - lontano(b))) {
    const da = Math.max(gradiCentro - anelloRitardo - 180, sullaSpirale(evento.dal));
    const a = Math.min(gradiCentro - anelloRitardo + 180, sullaSpirale(fineDi(evento)));
    if (a < da) continue; // lontano
    const tratti = [];
    for (let g = da; g <= a + 0.01; g += Math.max(0.5, (a - da) / 12)) tratti.push(proietta(sulGiro(g, ANELLO_RAGGI.eventi, 0.01)));
    if (tratti.length < 2) tratti.push(proietta(sulGiro(a + 0.6, ANELLO_RAGGI.eventi, 0.01)));
    const visibili = tratti.filter(Boolean);
    if (!visibili.length) continue;
    c.beginPath();
    visibili.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
    c.lineCap = 'round';
    c.lineWidth = Math.max(4, Math.min(12, 16 / visibili[0].z));
    c.strokeStyle = scuro ? '#ffffff' : '#5b2bd9';
    c.stroke();
    const mezzo = visibili[Math.floor(visibili.length / 2)];
    if (toccabile) anelloToccabili.push({ x: mezzo.x, y: mezzo.y, evento });
    if (mezzo.z < 5 && mezzo.x > -40 && mezzo.x < larga + 40) scritte.push({ mezzo, evento });
  }
  // Le scritte: dalla più vicina al giorno scelto; una che toccherebbe una già messa si salta.
  const occupati = [];
  for (const { mezzo, evento } of scritte) {
    const grandezza = Math.max(10, Math.min(13, 22 / mezzo.z));
    c.font = `600 ${grandezza}px -apple-system, system-ui, sans-serif`;
    const testo = evento.nome.length > 24 ? evento.nome.slice(0, 23) + '…' : evento.nome;
    const w = c.measureText(testo).width + 12;
    const box = { x: mezzo.x - w / 2, y: mezzo.y - 24, w, h: grandezza + 7 };
    if (occupati.some((o) => box.x < o.x + o.w && o.x < box.x + box.w && box.y < o.y + o.h && o.y < box.y + box.h)) continue;
    occupati.push(box);
    c.fillStyle = scuro ? 'rgba(20,14,40,0.82)' : 'rgba(255,255,255,0.9)';
    c.beginPath();
    c.roundRect(box.x, box.y, box.w, box.h, 8);
    c.fill();
    c.fillStyle = scuro ? '#f1edff' : '#1e1838';
    c.fillText(testo, mezzo.x, box.y + box.h / 2);
  }

  // Il giorno su cui si è: un segnalino.
  const qui = proietta(sulGiro(gradiCentro, (ANELLO_RAGGI.dentro + ANELLO_RAGGI.fuori) / 2, 0.02));
  if (qui) {
    c.beginPath();
    c.arc(qui.x, qui.y, Math.max(4, Math.min(9, 12 / qui.z)), 0, Math.PI * 2);
    c.fillStyle = '#ff5fa2';
    c.fill();
    c.lineWidth = 2;
    c.strokeStyle = '#ffffff';
    c.stroke();
  }
}

// Lo swipe nel Diario passa da una vista all'altra: verso sinistra la scheda dopo, verso destra quella prima.
let inizioSwipeDiario = null;
$('timeline').addEventListener('touchstart', (e) => {
  const t = e.touches[0];
  const dalBordo = t.clientX < 24 || t.clientX > window.innerWidth - 24;
  inizioSwipeDiario = e.touches.length === 1 && !dalBordo ? { x: t.clientX, y: t.clientY, quando: Date.now() } : null;
}, { passive: true });
$('timeline').addEventListener('touchend', (e) => {
  if (!inizioSwipeDiario) return;
  const t = e.changedTouches[0];
  const [dx, dy] = [t.clientX - inizioSwipeDiario.x, t.clientY - inizioSwipeDiario.y];
  const veloce = Date.now() - inizioSwipeDiario.quando < 600;
  inizioSwipeDiario = null;
  if (!veloce || Math.abs(dx) <= 70 || Math.abs(dx) <= Math.abs(dy) * 2) return;
  const vista = VISTE_DIARIO[VISTE_DIARIO.indexOf(vistaDiario) + (dx < 0 ? 1 : -1)];
  if (vista) cambiaVistaDiario(vista);
}, { passive: true });

function casellaRicordo(post) {
  const casella = el('button', {
    type: 'button',
    className: 'casella-ricordo' + (post.foto.length ? '' : ' solo-testo'),
    ariaLabel: `${dataLeggibile(post.data)}${post.ora ? ' ' + post.ora : ''}: ${titoloDi(post)}`,
    onclick: () => apriRicordo(post),
  });
  casella.dataset.data = post.data; // per vaiAlGiorno
  if (post.foto.length) {
    const url = URL.createObjectURL(post.foto[0]);
    urlTimeline.push(url);
    casella.append(el('img', { src: url, alt: '', loading: 'lazy' }));
    if (post.foto.length > 1) casella.append(el('span', { className: 'casella-segno', textContent: '❐', title: nFotoPost(post.foto.length) }));
    casella.append(el('span', { className: 'casella-data-foto', textContent: new Date(post.data + 'T00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }) }));
  } else {
    casella.append(
      el('span', { className: 'casella-data', textContent: new Date(post.data + 'T00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }) }),
      el('span', { className: 'casella-testo', textContent: (post.raccolta ? titoloDi(post) + (post.testo && titoloDi(post) !== post.testo.split('\n')[0] ? '\n' + post.testo : '') : post.testo) || '…' }));
  }
  if (post.raccolta) casella.append(el('span', { className: 'casella-raccolta', textContent: iconaDi(post.raccolta) || '🗂️', title: post.raccolta }));
  return casella;
}

// Il ricordo aperto, sopra la griglia: le foto una accanto all'altra (si scorrono col dito),
// sotto data, ora, testo, umore e tag. "Modifica" chiude e apre il modulo.
let urlRicordo = [];
function apriRicordo(post) {
  urlRicordo.forEach((u) => URL.revokeObjectURL(u));
  urlRicordo = post.foto.map((f) => URL.createObjectURL(f));
  const foto = urlRicordo.length ? el('div', { className: 'ricordo-foto' }, ...urlRicordo.map((url) => el('img', { src: url, alt: '', onclick: () => apriFoto(url) }))) : '';
  const contatore = urlRicordo.length > 1 ? el('span', { className: 'ricordo-contatore', textContent: `1 / ${urlRicordo.length}` }) : '';
  if (contatore) foto.onscroll = () => { contatore.textContent = `${Math.round(foto.scrollLeft / foto.clientWidth) + 1} / ${urlRicordo.length}`; };
  $('ricordo-contenuto').replaceChildren(
    el('div', { className: 'dlg-barra' },
      el('button', { type: 'button', className: 'btn-testo', textContent: 'Chiudi', onclick: () => $('dlg-ricordo').close() }),
      el('h2', { textContent: dataLeggibile(post.data) + (post.ora ? ' · ' + post.ora : '') }),
      el('button', { type: 'button', className: 'btn-testo', textContent: 'Modifica', onclick: () => { $('dlg-ricordo').close(); apriModulo(post); } })),
    foto ? el('div', { className: 'ricordo-foto-cornice' }, foto, contatore) : '',
    disegnaPost(post));
  $('dlg-ricordo').showModal();
  document.activeElement.blur(); // niente riquadro di selezione sul primo pulsante
  $('dlg-ricordo').scrollTop = 0;
}

// Le scritte di un ricordo aperto: raccolta, testo, umore e tag.
function disegnaPost(post) {
  const corpo = el('div', { className: 'post-corpo' });
  // Il luogo e l'evento a cui è collegato (toccandolo si apre la sua scheda).
  const evento = post.evento && eventoDi(post.evento);
  if (post.luogo || evento) {
    corpo.append(el('div', { className: 'post-dove' },
      post.luogo ? el('span', { textContent: '📍 ' + post.luogo }) : '',
      evento ? el('button', { type: 'button', onclick: () => apriSchedaEvento(evento) }, el('strong', { textContent: '🗓️ ' + evento.nome })) : ''));
  }
  // Un ricordo dell'archivio dice in che raccolta sta, e porta lì.
  if (post.raccolta) {
    corpo.append(el('p', { className: 'post-raccolta' },
      el('button', { className: 'btn-testo', textContent: post.raccolta + ' ›', onclick: () => { $('dlg-ricordo').close(); apriRaccolta(post.raccolta); } }),
      ' ' + descrizioneCampi(post)));
  }
  if (post.testo) corpo.append(el('p', { className: 'post-testo', textContent: post.testo }));
  // L'umore e i tag collegati alla pagina Oggi portano a quel giorno.
  const collegati = new Set(post.umore ? [post.umore] : []);
  for (const t of post.tags) if (opzioneDiOggi(t)) collegati.add(opzioneDiOggi(t).opzione);
  if (post.tags.length || collegati.size) {
    corpo.append(el('div', { className: 'chips' },
      ...tagArgomento(post).map((t) => el('button', {
        className: 'chip',
        textContent: t,
        onclick: () => { $('dlg-ricordo').close(); filtroTag = t; disegnaFiltri(); vaiA('diario'); },
      })),
      ...[...collegati].map((o) => el('button', {
        className: 'chip collegato',
        textContent: o + ' ↗',
        onclick: () => { $('dlg-ricordo').close(); apriGiorno(post.data); },
      }))));
  }
  return corpo;
}

function apriFoto(url) {
  $('foto-grande').src = url;
  $('dlg-foto').showModal();
}

// ---------------------------------------------------------------------------
// Modulo nuovo / modifica
// ---------------------------------------------------------------------------

// Senza post è un ricordo nuovo, per oggi o per il giorno indicato, e nella raccolta indicata.
function apriModulo(post = null, giorno = oggi(), raccolta = '') {
  inModifica = post;
  formFoto = post ? [...post.foto] : [];
  formTags = post ? [...post.tags] : [];
  formUmore = post ? post.umore : '';
  formRaccolta = post ? post.raccolta || '' : raccolta;
  formCampi = post ? { ...post.campi } : {};
  // Un ricordo nuovo in un giorno con un evento solo ci nasce già collegato.
  const delGiorno = eventiDel(post ? post.data : giorno);
  formEvento = post ? post.evento || '' : (delGiorno.length === 1 ? delGiorno[0].id : '');
  // Il luogo di un ricordo nuovo: quello dell'evento in corso, se ne ha; se no quello di solito.
  const eventoScelto = formEvento && eventoDi(formEvento);
  $('campo-luogo').value = post ? post.luogo || '' : (eventoScelto && eventoScelto.luoghi[0]) || luogoDiSolito();
  luogoIniziale = $('campo-luogo').value;

  $('dlg-titolo').textContent = post ? 'Modifica ricordo' : 'Nuovo ricordo';
  $('campo-data').value = post ? post.data : giorno;
  $('campo-ora').value = post ? post.ora : (giorno === oggi() ? oraAdesso() : '');
  $('campo-testo').value = post ? post.testo : '';
  $('campo-tag').value = '';
  $('campo-umore').value = '';
  $('btn-elimina').hidden = !post;
  $('btn-cartella').hidden = !cartella;

  disegnaAnteprime();
  disegnaRaccoltaModulo();
  disegnaTagModulo();
  disegnaUmoreModulo();
  disegnaEventoModulo();
  disegnaLuogoModulo();
  $('dlg-post').showModal();
  modulOriginale = firmaModulo();
}

// La bozza: mentre si scrive, quello che c'è nel modulo resta da parte, così se la pagina si
// ricarica (iPhone a volte lo fa tornando dalla libreria foto) il ricordo riparte da lì. Le
// scritte stanno in localStorage, le foto in un database a parte (`diario-bozza`, che non va sul
// Drive né nel backup), come byte: i File si ricreano alla ripresa (vedi la nota in CLAUDE.md
// sui File letti da IndexedDB). Si butta salvando, annullando o eliminando.
const CHIAVE_BOZZA = 'diario.bozza';
const dbBozza = new Promise((resolve, reject) => {
  const req = indexedDB.open('diario-bozza', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('foto');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
async function fotoBozza(modo, operazione) {
  const db = await dbBozza;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('foto', modo);
    const req = operazione(tx.objectStore('foto'));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

// Quello che c'è nel modulo, foto escluse (servono a capire se è cambiato qualcosa).
function statoModulo() {
  return {
    id: inModifica ? inModifica.id : null,
    data: $('campo-data').value,
    ora: $('campo-ora').value,
    testo: $('campo-testo').value,
    tags: formTags,
    umore: formUmore,
    raccolta: formRaccolta,
    campi: formCampi,
    evento: formEvento,
    luogo: $('campo-luogo').value,
  };
}
let modulOriginale = ''; // lo stato all'apertura, con le foto, per sapere se si è cambiato qualcosa
const firmaModulo = () => JSON.stringify({ ...statoModulo(), foto: formFoto.map((f) => f.name + f.size) });
const moduloCambiato = () => $('dlg-post').open && firmaModulo() !== modulOriginale;

let ultimaFotoBozza = '';
async function salvaBozza() {
  if (!$('dlg-post').open) return;
  if (!moduloCambiato()) { dimenticaBozza(); return; }
  try { localStorage.setItem(CHIAVE_BOZZA, JSON.stringify(statoModulo())); } catch { /* senza localStorage niente bozza */ }
  // Le foto si riscrivono solo quando cambiano.
  const quali = formFoto.map((f) => f.name + f.size).join('|');
  if (quali === ultimaFotoBozza) return;
  ultimaFotoBozza = quali;
  try {
    const foto = await Promise.all(formFoto.map(async (f) => ({ nome: f.name, dati: await f.arrayBuffer() })));
    await fotoBozza('readwrite', (st) => st.put(foto, 'bozza'));
  } catch (err) { console.error(err); }
}
function dimenticaBozza() {
  try { localStorage.removeItem(CHIAVE_BOZZA); } catch { /* niente */ }
  ultimaFotoBozza = '';
  fotoBozza('readwrite', (st) => st.delete('bozza')).catch(console.error);
}
// All'apertura (dopo il PIN): se c'è una bozza riapre il modulo con quello che c'era.
async function riprendiBozza() {
  let bozza;
  try { bozza = JSON.parse(localStorage.getItem(CHIAVE_BOZZA)); } catch { return; }
  if (!bozza || $('dlg-post').open) return;
  const post = bozza.id ? posts.find((p) => p.id === bozza.id) : null;
  if (bozza.id && !post) { dimenticaBozza(); return; } // il ricordo nel frattempo è stato eliminato
  let foto = null;
  try { foto = await fotoBozza('readonly', (st) => st.get('bozza')); } catch (err) { console.error(err); }
  mostraPagina('diario');
  apriModulo(post, bozza.data || oggi(), bozza.raccolta);
  $('campo-ora').value = bozza.ora;
  $('campo-testo').value = bozza.testo;
  formTags = bozza.tags || [];
  formUmore = bozza.umore || '';
  formCampi = bozza.campi || {};
  formEvento = bozza.evento || '';
  $('campo-luogo').value = bozza.luogo ?? $('campo-luogo').value;
  if (foto) {
    formFoto = foto.map((f) => new File([f.dati], f.nome, { type: 'image/jpeg' }));
    ultimaFotoBozza = formFoto.map((f) => f.name + f.size).join('|');
  }
  disegnaRaccoltaModulo();
  disegnaTagModulo();
  disegnaUmoreModulo();
  disegnaEventoModulo();
  disegnaLuogoModulo();
  disegnaAnteprime();
  $('dlg-titolo').textContent += ' · ripreso';
}

// Annulla (o Esc): se si è cambiato qualcosa chiede prima, perché si butta tutto.
function annullaModulo() {
  if (moduloCambiato() && !confirm(inModifica ? 'Buttare le modifiche a questo ricordo?' : 'Buttare quello che hai scritto?')) return;
  chiudiModulo();
}

// La raccolta dell'archivio e i suoi campi; "Solo diario" vuol dire nessuna.
function disegnaRaccoltaModulo() {
  $('campo-raccolta').replaceChildren(
    el('option', { value: '', textContent: 'Solo diario' }),
    ...RACCOLTE.map((r) => el('option', { value: r.nome, textContent: conIcona(r.nome) })),
  );
  $('campo-raccolta').value = formRaccolta;
  const raccolta = raccoltaChiamata(formRaccolta);
  $('campi-raccolta').replaceChildren(...(raccolta ? raccolta.campi : []).map((campo) => {
    if (campo.tipo === 'voto') {
      const cambia = (n) => {
        formCampi[campo.nome] = n;
        disegnaRaccoltaModulo();
      };
      return creaVoto({ nome: campo.nome, valore: formCampi[campo.nome], parole: SCALA.map(() => ''), scegli: cambia, togli: () => cambia(undefined) });
    }
    return el('label', {}, campo.nome, el('input', {
      type: campo.tipo === 'data' ? 'date' : 'text',
      value: formCampi[campo.nome] || '',
      autocapitalize: 'sentences',
      oninput: (e) => { formCampi[campo.nome] = e.target.value; },
      onkeydown: (e) => { if (e.key === 'Enter') e.preventDefault(); }, // Invio qui non salva il ricordo
    }));
  }));
}

// I campi compilati della raccolta scelta; quelli di un'altra raccolta si lasciano.
function campiCompilati() {
  const raccolta = raccoltaChiamata(formRaccolta);
  const campi = {};
  for (const { nome } of raccolta ? raccolta.campi : []) {
    const valore = typeof formCampi[nome] === 'string' ? formCampi[nome].trim() : formCampi[nome];
    if (valore) campi[nome] = valore;
  }
  return campi;
}

function chiudiModulo() {
  dimenticaBozza();
  $('dlg-post').close();
  urlAnteprime.forEach((u) => URL.revokeObjectURL(u));
  urlAnteprime = [];
}

function disegnaAnteprime() {
  urlAnteprime.forEach((u) => URL.revokeObjectURL(u));
  urlAnteprime = [];
  $('anteprime').replaceChildren(...formFoto.map((blob, i) => {
    const url = URL.createObjectURL(blob);
    urlAnteprime.push(url);
    return el('div', { className: 'anteprima' },
      el('img', { src: url, alt: '' }),
      el('button', {
        type: 'button',
        textContent: '×',
        ariaLabel: 'Rimuovi foto',
        onclick: () => { formFoto.splice(i, 1); disegnaAnteprime(); salvaBozza(); },
      }),
    );
  }));
}

function disegnaTagModulo() {
  $('tag-scelti').replaceChildren(...formTags.map((t) => el('button', {
    type: 'button',
    className: 'chip attivo',
    textContent: t + ' ×',
    onclick: () => { formTags = formTags.filter((x) => x !== t); disegnaTagModulo(); },
  })));

  const bozza = $('campo-tag').value.trim().toLowerCase();
  // Le opzioni della pagina Oggi si propongono solo quando si comincia a scrivere: sono tante.
  const proposti = bozza ? tagProposti() : tuttiITags();
  const suggeriti = proposti.filter((t) => !formTags.includes(t) && t.toLowerCase().includes(bozza));
  $('tag-suggeriti').replaceChildren(...suggeriti.map((t) => el('button', {
    type: 'button',
    className: 'chip',
    textContent: '+ ' + t,
    onclick: () => { aggiungiTag(t); },
  })));
}

// Aggiunge un tag al modulo; se esiste già scritto diversamente (maiuscole) riusa quello.
function aggiungiTag(grezzo) {
  const nome = maiuscolaIniziale(grezzo.trim().replace(/\s+/g, ' '));
  if (nome) {
    const uguale = (t) => t.toLowerCase() === nome.toLowerCase();
    if (!formTags.some(uguale)) formTags.push(tagProposti().find(uguale) || nome);
  }
  $('campo-tag').value = '';
  disegnaTagModulo();
}

// Umori già pronti: all'inizio il gruppo Umore di Oggi ha questi. Quel gruppo e l'umore dei
// ricordi sono la stessa cosa: un umore nuovo scritto in un ricordo entra nel gruppo.
const UMORI_DI_BASE = ['Felice', 'Sereno', 'Entusiasta', 'Grato', 'Innamorato', 'Nostalgico', 'Annoiato', 'Ansioso', 'Triste', 'Arrabbiato'];

// Gli umori dei ricordi, dal più usato
function umoriUsati() {
  const conteggio = new Map();
  for (const p of posts) if (p.umore) conteggio.set(p.umore, (conteggio.get(p.umore) || 0) + 1);
  return [...conteggio.keys()].sort((a, b) => conteggio.get(b) - conteggio.get(a));
}

// Gli umori da proporre in un ricordo: le opzioni del gruppo Umore. Un umore tolto dal gruppo
// resta nei ricordi che lo hanno, ma non si propone più. Senza gruppo, quelli già usati.
function tuttiGliUmori() {
  const gruppo = gruppiAttuali().find((g) => g.nome === GRUPPO_UMORE);
  return gruppo ? gruppo.opzioni : umoriUsati();
}

// Un umore solo per ricordo: toccarne un altro lo sostituisce, toccare quello scelto lo toglie.
function disegnaUmoreModulo() {
  const umori = [...new Set([...(formUmore ? [formUmore] : []), ...tuttiGliUmori()])];
  $('umore-scelte').replaceChildren(...umori.map((u) => el('button', {
    type: 'button',
    className: 'chip' + (u === formUmore ? ' attivo' : ''),
    textContent: u,
    onclick: () => { formUmore = formUmore === u ? '' : u; disegnaUmoreModulo(); },
  })));
}

// Un umore scritto a mano; se esiste già scritto diversamente (maiuscole) riusa quello.
function scegliUmore(grezzo) {
  const nome = maiuscolaIniziale(grezzo.trim().replace(/\s+/g, ' '));
  if (nome) formUmore = tuttiGliUmori().find((u) => u.toLowerCase() === nome.toLowerCase()) || nome;
  $('campo-umore').value = '';
  disegnaUmoreModulo();
}

async function salvaModulo() {
  aggiungiTag($('campo-tag').value); // un tag scritto ma non confermato vale comunque
  if ($('campo-umore').value.trim()) scegliUmore($('campo-umore').value); // lo stesso per l'umore

  const testo = $('campo-testo').value.trim();
  const campi = campiCompilati();
  if (!testo && !formFoto.length && !Object.keys(campi).length) {
    alert('Scrivi qualcosa o aggiungi almeno una foto.');
    return;
  }

  const adesso = Date.now();
  const data = $('campo-data').value || oggi();
  const luogo = maiuscolaIniziale($('campo-luogo').value.trim().replace(/\s+/g, ' '));
  await salvaPost({
    id: inModifica ? inModifica.id : nuovoId(),
    data,
    ora: $('campo-ora').value,
    testo,
    tags: formTags,
    umore: formUmore,
    ...(formRaccolta ? { raccolta: formRaccolta, campi } : {}),
    ...(formEvento && eventoDi(formEvento) ? { evento: formEvento } : {}),
    ...(luogo ? { luogo } : {}),
    foto: conNome(formFoto, data),
    creato: inModifica ? inModifica.creato : adesso,
    modificato: adesso,
  });
  aggiungiAlGruppoUmore(formUmore);
  // Il luogo scritto apposta entra anche tra quelli dell'evento collegato.
  const evento = formEvento && eventoDi(formEvento);
  if (evento && luogo && luogo !== luogoIniziale && !evento.luoghi.some((l) => stessoNome(l, luogo))) salvaEvento({ ...evento, luoghi: [...evento.luoghi, luogo] });
  chiudiModulo();
  await ricarica();
}

// ---------------------------------------------------------------------------
// Oggi
//
// La seconda pagina, dopo la Home: per un giorno, le opzioni di ogni gruppo (Umore, Dormito...)
// da scegliere con un tocco. Ogni tocco si salva da solo; in un gruppo se ne
// possono scegliere più di una. I gruppi e le opzioni sono dati, non codice:
// quelli creati dall'app stanno solo nell'archivio e sul Drive, non su GitHub,
// che è pubblico. Per questo in GRUPPI_DI_BASE non vanno messe cose private.
//
// Un gruppo può essere di tre tipi:
//   - a scelte (senza `tipo`): nel giorno è un elenco delle opzioni scelte;
//   - 'scala': ogni opzione ha un valore da 1 a 9 e in `estremi` cosa vogliono dire 1 e 9;
//   - 'conteggio': ogni opzione è un numero (caffè, bicchieri d'acqua...).
// Per gli ultimi due nel giorno c'è { opzione: numero }.
// ---------------------------------------------------------------------------

const GRUPPO_UMORE = 'Umore';
// 5 è una giornata come al solito; 1 e 9 sono rari, tra le peggiori e le migliori.
const SCALA = [1, 2, 3, 4, 5, 6, 7, 8, 9];
// Ogni gruppo di voti ha la sua scala: `minimo` e `massimo` (da 1 a 9 se non ci sono) e, se
// lo si sceglie, `normale`, il numero che vuol dire "come al solito" (una voglia da -1 a 2,
// normale 0). Senza normale la scala è dritta: il minimo vale 1, il massimo 9 e il resto in
// proporzione (da 1 a 4: 1 → 1, 2 → 3,7, 3 → 6,3, 4 → 9); "come al solito" è il numero di
// mezzo, se c'è (sulle scale pari no). Anche un oggetto con questi campi fa da scala (SCALA_BASE).
const SCALA_BASE = { minimo: 1, massimo: 9 };
const CASELLE_MAX = 11; // quante caselle stanno in una riga del telefono
const minimoDi = (scala) => scala.minimo ?? 1;
const massimoDi = (scala) => scala.massimo ?? 9;
const conNormale = (scala) => scala.normale !== undefined && scala.normale !== null;
// undefined se la scala non ce l'ha
function normaleDi(scala) {
  if (conNormale(scala)) return scala.normale;
  const mezzo = (minimoDi(scala) + massimoDi(scala)) / 2;
  return Number.isInteger(mezzo) ? mezzo : undefined;
}
const scalaDi = (scala) => Array.from({ length: massimoDi(scala) - minimoDi(scala) + 1 }, (_, i) => minimoDi(scala) + i);
// "−1", "+2" sulle scale che vanno sotto lo zero; altrimenti il numero com'è.
const scriviSuScala = (n, scala) => (minimoDi(scala) < 0 && n > 0 ? '+' : '') + numeroLeggibile(Math.round(n * 10) / 10).replace('-', '−');
// Come si legge un voto di un gruppo: rispetto al suo normale, così sotto il normale è negativo
// (da 1 a 5 con normale 3: −2, −1, 0, +1, +2; Felicità da −4 a +4). Restano come sono le scale al
// contrario (Ansia da 0 a 3) e i voti fuori dai gruppi (archivio, sempre da 1 a 9). Nei dati e nel
// pulsante "Scala: …" i numeri restano quelli veri.
function mostraSuScala(n, scala) {
  const zero = normaleDi(scala);
  if (scala.tipo !== 'scala' || scala.contrario || zero === undefined || zero === 0) return scriviSuScala(n, scala);
  const d = Math.round((n - zero) * 10) / 10;
  return (d > 0 ? '+' : '') + numeroLeggibile(d).replace('-', '−');
}
const descriviScala = (scala) => `da ${scriviSuScala(minimoDi(scala), scala)} a ${scriviSuScala(massimoDi(scala), scala)}`
  + (conNormale(scala) ? `, normale ${scriviSuScala(scala.normale, scala)}` : '')
  + (scala.contrario ? ', al contrario' : '');

// Un voto riportato da 1 a 9, per benessere e colori: il minimo vale 1 e il massimo 9. Con un
// normale scelto, quello vale 5 e il resto va in proporzione da ciascuna parte (da -1 a 2: -1 → 1,
// 0 → 5, 1 → 7, 2 → 9); senza, in proporzione su tutta la scala.
// Una scala `contrario` (Ansia da 0 a 3: più è alta, peggio è) si legge rovesciata: 0 → 5, 3 → 1.
function suNove(n, scala) {
  const [min, max] = [minimoDi(scala), massimoDi(scala)];
  let v;
  if (!conNormale(scala)) v = 1 + ((n - min) * 8) / (max - min);
  else {
    const normale = scala.normale;
    v = n <= normale
      ? (normale === min ? 5 : 1 + ((n - min) * 4) / (normale - min))
      : (normale === max ? 5 : 5 + ((n - normale) * 4) / (max - normale));
  }
  if (scala.contrario) v = 10 - v;
  return Math.min(9, Math.max(1, v));
}
// Al contrario: da 1–9 a un numero intero della scala (per i voti dell'archivio e per cambiare scala).
function daNove(v, scala) {
  if (scala.contrario) v = 10 - v;
  const [min, max] = [minimoDi(scala), massimoDi(scala)];
  let n;
  if (!conNormale(scala)) n = min + ((v - 1) * (max - min)) / 8;
  else n = v <= 5 ? min + ((v - 1) * (scala.normale - min)) / 4 : scala.normale + ((v - 5) * (max - scala.normale)) / 4;
  return Math.min(max, Math.max(min, Math.round(n)));
}
const GRUPPI_DI_BASE = [
  { nome: GRUPPO_UMORE, opzioni: UMORI_DI_BASE },
  { nome: 'Attività fisica', opzioni: ['Niente', 'Palestra', 'Calisthenics'] },
  { nome: 'Hobby', opzioni: ['Musical', 'Uncinetto', 'Tromba', 'Leggere'] },
  {
    nome: 'Come sto',
    tipo: 'scala',
    opzioni: ['Felicità', 'Soddisfazione di oggi', 'Serenità', 'Energia', 'Motivazione', 'Connessione', 'Realizzazione'],
    estremi: {
      Felicità: ['Triste, giù', 'Felicissimo'],
      'Soddisfazione di oggi': ['Giornata da dimenticare', 'Giornata come la volevo'],
      Serenità: ['Agitato, in ansia', 'Tranquillo, leggero'],
      Energia: ['Spento, stanco', 'Carico'],
      Motivazione: ['Nessuna voglia di fare', 'Voglia di fare tutto'],
      Connessione: ['Solo, distante', 'Vicino agli altri'],
      Realizzazione: ['Non ho combinato niente', 'Ho fatto qualcosa che conta'],
    },
  },
  // Le ore sono un numero da scrivere; il riposo è come ci si sente al risveglio.
  {
    nome: 'Sonno',
    tipo: 'scala',
    opzioni: ['Ore dormite', 'Riposo'],
    numeri: ['Ore dormite'],
    estremi: { Riposo: ['Distrutto', 'Riposatissimo'] },
  },
  // Elenchi che crescono sempre (vedi disegnaRicerca): partono vuoti, si riempiono scrivendo.
  { nome: 'Eventi', opzioni: [], ricerca: true, sezione: 'Attività' },
  { nome: 'Persone', opzioni: [], ricerca: true, sezione: 'Attività' },
];
// I gruppi di base arrivati quando qualcuno aveva già i suoi: gli compaiono in fondo,
// e se li toglie non tornano, perché salvaGruppi li segna in `offerti`.
const GRUPPI_AGGIUNTI_DOPO = ['Come sto', 'Sonno', 'Eventi', 'Persone'];

// I gruppi stanno in sezioni, ognuna un riquadro. Quelle di chi usa il diario sono nelle
// impostazioni (`sezioni`), e ogni gruppo ha la sua in `sezione`.
const SEZIONI_DI_BASE = ['Salute mentale', 'Salute fisica', 'Attività'];
const SEZIONE_ALTRO = 'Altro'; // in fondo, per i gruppi senza sezione
const sezioniAttuali = () => (impostazioniGruppi && impostazioniGruppi.sezioni) || SEZIONI_DI_BASE;

// La sezione scelta dall'app; per i gruppi mai spostati, una pensata a partire dal tipo.
function sezioneDi(gruppo) {
  const genitore = genitoreDi(gruppo);
  if (genitore) return sezioneDi(genitore);
  const sezioni = sezioniAttuali();
  if (sezioni.includes(gruppo.sezione)) return gruppo.sezione;
  const proposta = gruppo.nome === GRUPPO_UMORE || (gruppo.tipo === 'scala' && gruppo.nome !== 'Sonno') ? 'Salute mentale'
    : gruppo.tipo === 'conteggio' || ['Sonno', 'Dormito', 'Attività fisica'].includes(gruppo.nome) ? 'Salute fisica'
    : gruppo.nome === 'Hobby' ? 'Attività'
    : SEZIONE_ALTRO;
  return sezioni.includes(proposta) ? proposta : SEZIONE_ALTRO;
}

// Un gruppo può stare dentro un altro (`dentro`: il suo nome), per esempio dei conteggi dentro
// Abitudini: si vede nel riquadro dell'altro, ma nei dati resta un gruppo a sé. Un livello solo: se
// l'altro non c'è più, o sta a sua volta dentro un gruppo, torna a stare da solo.
function genitoreDi(gruppo) {
  if (!gruppo.dentro || gruppo.dentro === gruppo.nome) return null;
  return gruppiAttuali().find((g) => g.nome === gruppo.dentro && !g.dentro) || null;
}

const figliDi = (gruppo) => gruppiAttuali().filter((f) => genitoreDi(f) && genitoreDi(f).nome === gruppo.nome);

// Un gruppo dentro un altro con una voce sola che si chiama come lui (Caffè dentro
// Abitudini) si mostra e si cambia come una voce dell'altro: nei dati resta
// un gruppo solo perché ha un tipo o una scala diversi.
const eVoceDentro = (gruppo) => !!gruppo.tipo && gruppo.opzioni.length === 1 && gruppo.opzioni[0] === gruppo.nome && !!genitoreDi(gruppo);

// Il nome di una voce sulla sua riga; vuoto in un gruppo principale con una voce sola che si
// chiama come lui (Relax), dove il nome c'è già nel titolo.
const nomeSullaRiga = (gruppo, voce) => (gruppo.opzioni.length === 1 && voce === gruppo.nome && !genitoreDi(gruppo) ? '' : conIcona(voce));

// I gruppi in ordine: ogni principale seguito da quelli che ha dentro (per le Impostazioni).
const gruppiInOrdine = () => gruppiAttuali().filter((g) => !genitoreDi(g)).flatMap((g) => [g, ...figliDi(g)]);

// Il gruppo Umore si chiama così nei dati (ci sono legati i ricordi), ma si mostra così.
const nomeMostrato = (gruppo) => (gruppo.nome === GRUPPO_UMORE ? 'Umore generale' : gruppo.nome);

// Ogni cosa può avere un'icona (un'emoji): sezioni, gruppi, opzioni, voci, raccolte.
// Qui ci sono solo quelle delle cose di base; le altre si scelgono in Modifica e stanno
// nelle impostazioni (`icone`, per nome in minuscolo), come i gruppi personali.
const ICONE_DI_BASE = Object.fromEntries(Object.entries({
  'Salute mentale': '🧠', 'Salute fisica': '💪', Attività: '🎨', Altro: '📌',
  Umore: '🙂', 'Attività fisica': '🏃', Hobby: '🎨', 'Come sto': '🌤️', Sonno: '😴',
  Felicità: '😊', 'Soddisfazione di oggi': '✅', Serenità: '🕊️', Energia: '⚡',
  Motivazione: '🚀', Connessione: '🤝', Realizzazione: '🏆', 'Ore dormite': '🛏️', Riposo: '🔋',
  Niente: '➖', Palestra: '🏋️', Calisthenics: '🤸', Musical: '🎭', Uncinetto: '🧶', Eventi: '🗓️', Persone: '👥', Tromba: '🎺', Leggere: '📚',
  Felice: '😄', Sereno: '😌', Entusiasta: '🤩', Grato: '🙏', Innamorato: '😍', Nostalgico: '🥲',
  Annoiato: '😐', Ansioso: '😰', Triste: '😢', Arrabbiato: '😠',
  Libri: '📚', Film: '🎬', 'Persone nuove': '👋', Conversazioni: '💬', 'Idee e intuizioni': '💡', Fantasie: '🌈', Sogni: '🌙',
  Scoperte: '🔍', Ragionamenti: '🧩', Scatti: '📷', 'Giorni belli': '⭐',
}).map(([nome, icona]) => [nome.toLowerCase(), icona]));

// L'icona scelta vale più di quella di base; una scelta vuota vuol dire nessuna icona.
function iconaDi(nome) {
  const scelte = (impostazioniGruppi && impostazioniGruppi.icone) || {};
  const chiave = nome.toLowerCase();
  return chiave in scelte ? scelte[chiave] : ICONE_DI_BASE[chiave] || '';
}
const conIcona = (nome, mostrato = nome) => (iconaDi(nome) ? iconaDi(nome) + ' ' + mostrato : mostrato);

function cambiaIcona(nome) {
  const scritta = prompt(`Icona per ${nome} (un'emoji; vuoto per nessuna)`, iconaDi(nome));
  if (scritta === null) return;
  const icone = { ...((impostazioniGruppi && impostazioniGruppi.icone) || {}), [nome.toLowerCase()]: scritta.trim() };
  salvaImpostazioni({ icone });
}

// In Modifica, davanti a ogni nome: mostra l'icona e toccandolo la si cambia.
const pulsanteIcona = (nome) => el('button', {
  type: 'button',
  className: 'btn-icona' + (iconaDi(nome) ? '' : ' senza'),
  textContent: iconaDi(nome) || '+',
  ariaLabel: 'Icona di ' + nome,
  onclick: (e) => { e.stopPropagation(); cambiaIcona(nome); },
});
// Un titolo (sezione, gruppo, voce) con la sua icona; in Modifica l'icona si può cambiare.
const titoloConIcona = (tag, nome, mostrato = nome, props = {}) => (modificaGruppi
  ? el(tag, props, pulsanteIcona(nome), mostrato)
  : el(tag, { ...props, textContent: conIcona(nome, mostrato) }));
const ID_GRUPPI = 'impostazioni-gruppi';
const PAUSA_PRIMA_DI_SINCRONIZZARE = 2000;

let giornoMostrato = null; // la data mostrata nella pagina Oggi; null vuol dire oggi
let modificaGruppi = false; // true mentre si tolgono gruppi e opzioni
const gruppiAperti = new Set(); // i gruppi che mostrano tutte le opzioni invece di una riga sola
const sezioniAperte = new Set(); // le sezioni aperte; le altre mostrano una riga di riassunto
const COLORI_GRUPPI = 6; // quanti colori ci sono in style.css (.colore-0, .colore-1...), uno per sezione
let codaSalvataggi = Promise.resolve(); // i tocchi si salvano uno alla volta, nell'ordine
let attesaSincronizzazione = null;

const giornataDel = (data) => giornate.find((g) => g.data === data);
const recordDellaGiornata = () => [...giornate, ...eventi, ...(impostazioniGruppi ? [impostazioniGruppi] : [])];
const stessoNome = (a, b) => a.toLowerCase() === b.toLowerCase();
const giornataPiena = (giornata) => !!giornata && (Object.keys(giornata.scelte).length > 0 || !!giornata.stella);
const giornataBella = (data) => !!(giornataDel(data) || {}).stella;
const numeroLeggibile = (n) => String(n).replace('.', ',');

function gruppiAttuali() {
  if (!impostazioniGruppi) return GRUPPI_DI_BASE;
  const { gruppi, offerti = [] } = impostazioniGruppi;
  const nuovi = GRUPPI_DI_BASE.filter((g) => GRUPPI_AGGIUNTI_DOPO.includes(g.nome)
    && !offerti.includes(g.nome) && !gruppi.some((x) => stessoNome(x.nome, g.nome)));
  return [...gruppi, ...nuovi];
}

// Il gruppo con quel nome. Se è stato tolto dall'elenco, uno fatto apposta per mostrare
// quello che resta nei giorni in cui era segnato.
function gruppoChiamato(nome, segnato) {
  return gruppiAttuali().find((g) => g.nome === nome)
    || { nome, opzioni: [], ...(segnato && !Array.isArray(segnato) ? { tipo: 'conteggio' } : {}) };
}

// I valori di un gruppo a scala o a conteggio in un giorno: { opzione: numero }.
// Un gruppo diventato conteggio ha i giorni segnati quando era a scelte: lì vale 1.
// Uno diventato slider lì non ha valori (le parole di prima le mostra disegnaScale).
function valoriDi(gruppo, segnato) {
  if (Array.isArray(segnato)) return segnato.length && gruppo.tipo === 'conteggio' ? { [gruppo.nome]: 1 } : {};
  return segnato || {};
}

// Le giornate di prima dei gruppi avevano `attivita`: qui diventano scelte. Il campo
// vecchio, con le ore, resta nel file e non si usa più.
function scelteDi(giornata) {
  if (giornata.scelte) return giornata.scelte;
  const scelte = {};
  for (const { nome } of giornata.attivita || []) {
    const gruppo = { Palestra: 'Attività fisica', Calisthenics: 'Attività fisica', Musical: 'Hobby', Uncinetto: 'Hobby', Tromba: 'Hobby' }[nome] || 'Altro';
    scelte[gruppo] = [...(scelte[gruppo] || []), nome];
  }
  return scelte;
}

// Un tag di un ricordo uguale a un'opzione di Oggi non è un argomento: segna quell'opzione
// per il giorno del ricordo. Il legame si calcola ogni volta e non è salvato: nel post resta
// il tag, così togliendolo (o eliminando il ricordo, o togliendo l'opzione) tutto torna da sé.
// Restituisce { gruppo, opzione }, oppure undefined se il tag è un argomento normale.
function opzioneDiOggi(tag) {
  for (const gruppo of gruppiAttuali()) {
    if (gruppo.tipo) continue; // scale e conteggi hanno numeri, non si segnano con un tag
    const opzione = gruppo.opzioni.find((o) => stessoNome(o, tag));
    if (opzione) return { gruppo: gruppo.nome, opzione };
  }
  return undefined;
}

const tagArgomento = (post) => post.tags.filter((t) => !opzioneDiOggi(t));

// I tag da proporre nel modulo: gli argomenti già usati e tutte le opzioni di Oggi
function tagProposti() {
  return [...new Set([...tuttiITags(), ...gruppiAttuali().filter((g) => !g.tipo).flatMap((g) => g.opzioni)])];
}

// Map(gruppo -> Map(opzione -> i ricordi che la segnano)) per un giorno:
// li segnano l'umore del ricordo e i tag uguali a un'opzione.
function scelteDaRicordi(data) {
  const scelte = new Map();
  const segna = (gruppo, opzione, post) => {
    if (!scelte.has(gruppo)) scelte.set(gruppo, new Map());
    const opzioni = scelte.get(gruppo);
    if (!opzioni.has(opzione)) opzioni.set(opzione, []);
    if (!opzioni.get(opzione).includes(post)) opzioni.get(opzione).push(post);
  };
  for (const post of posts) {
    if (post.data !== data) continue;
    if (post.umore) segna(GRUPPO_UMORE, post.umore, post);
    for (const tag of post.tags) {
      const collegata = opzioneDiOggi(tag);
      if (collegata) segna(collegata.gruppo, collegata.opzione, post);
    }
  }
  return scelte;
}

// Un umore scritto in un ricordo diventa un'opzione del gruppo (se il gruppo c'è ancora).
function aggiungiAlGruppoUmore(umore) {
  const gruppo = gruppiAttuali().find((g) => g.nome === GRUPPO_UMORE);
  if (!umore || !gruppo || gruppo.opzioni.some((o) => stessoNome(o, umore))) return;
  salvaGruppi(gruppiAttuali().map((g) => (g === gruppo ? { ...g, opzioni: [...g.opzioni, umore] } : g)));
}

// Il voto di una raccolta dell'archivio (per esempio Scatti) può segnare una scala di Oggi:
// si sceglie dall'archivio e sta in impostazioniGruppi.collegamenti. Il verso è uno solo:
// segnare la scala a mano non crea niente nell'archivio.
// Restituisce Map(voce -> il ricordo che la segna) per quel gruppo in quel giorno.
function valoriDaArchivio(data, nomeGruppo) {
  const collegamenti = (impostazioniGruppi && impostazioniGruppi.collegamenti) || {};
  const segnate = new Map();
  for (const post of posts) {
    const collegata = post.data === data && post.raccolta && collegamenti[post.raccolta];
    const voto = collegata && votoDi(post);
    if (voto && collegata.gruppo === nomeGruppo && !segnate.has(collegata.voce)) segnate.set(collegata.voce, post);
  }
  return segnate;
}

// Tutto ciò che è segnato in un giorno, a mano o dai ricordi: { gruppo: [opzioni] o { opzione: numero } }
function scelteDelGiorno(data) {
  const giornata = giornataDel(data);
  const scelte = { ...(giornata ? giornata.scelte : {}) };
  for (const [gruppo, opzioni] of scelteDaRicordi(data)) {
    scelte[gruppo] = [...new Set([...(scelte[gruppo] || []), ...opzioni.keys()])];
  }
  for (const { gruppo } of Object.values((impostazioniGruppi && impostazioniGruppi.collegamenti) || {})) {
    const daArchivio = valoriDaArchivio(data, gruppo);
    if (!daArchivio.size) continue;
    const g = gruppoChiamato(gruppo, scelte[gruppo]);
    scelte[gruppo] = { ...valoriDi(g, scelte[gruppo]) };
    for (const [voce, post] of daArchivio) scelte[gruppo][voce] = daNove(votoDi(post), g);
  }
  return scelte;
}

// "Hobby: Musical · Come sto: Energia 6, Serenità 4 · Caffè: 3"
function testoScelte(scelte) {
  return Object.entries(scelte).map(([nome, segnato]) => {
    const gruppo = gruppoChiamato(nome, segnato);
    const titolo = nomeMostrato(gruppo);
    // Uno slider appena convertito mostra le parole scelte prima (vedi disegnaScale).
    if (!gruppo.tipo || (Array.isArray(segnato) && gruppo.tipo === 'scala')) return `${titolo}: ${segnato.join(', ')}`;
    // I voti si leggono come nelle caselle: con la loro parola, o rispetto al normale.
    const scritto = (voce, n) => (gruppo.tipo === 'scala' && !eNumero(gruppo, voce)
      ? paroleDi(gruppo, voce)[n - minimoDi(gruppo)] || mostraSuScala(n, gruppo) : numeroLeggibile(n));
    const valori = Object.entries(valoriDi(gruppo, segnato));
    if (valori.length === 1 && valori[0][0] === nome) return `${titolo}: ${scritto(...valori[0])}`;
    return `${titolo}: ${valori.map(([voce, n]) => `${voce} ${scritto(voce, n)}`).join(', ')}`;
  }).join(' · ');
}

// Salva subito in memoria e nell'archivio; verso il deposito parte poco dopo l'ultimo tocco.
function registra(record) {
  codaSalvataggi = codaSalvataggi.then(() => salvaPost(record)).catch(mostraErrore);
  clearTimeout(attesaSincronizzazione);
  attesaSincronizzazione = setTimeout(() => { codaCopia = codaCopia.then(sincronizza); }, PAUSA_PRIMA_DI_SINCRONIZZARE);
}

// cambi: { gruppi }, { sezioni }, { icone } o { collegamenti }; il resto delle impostazioni resta com'è.
// ridisegna = false: per i cambi che la pagina mostra già da sé (i cursori della Timeline).
function salvaImpostazioni(cambi, ridisegna = true) {
  const adesso = Date.now();
  impostazioniGruppi = {
    ...impostazioniGruppi,
    id: ID_GRUPPI,
    tipo: 'gruppi',
    gruppi: gruppiAttuali(),
    offerti: GRUPPI_AGGIUNTI_DOPO,
    foto: [],
    creato: impostazioniGruppi ? impostazioniGruppi.creato : adesso,
    ...cambi,
    modificato: adesso,
  };
  registra(impostazioniGruppi);
  if (ridisegna) disegnaPagina();
}

function salvaGruppi(gruppi) {
  salvaImpostazioni({ gruppi });
}

// Cambia il gruppo con quel nome (che deve essere nell'elenco).
function cambiaGruppo(nome, modifica) {
  salvaGruppi(gruppiAttuali().map((g) => (g.nome === nome ? modifica(g) : g)));
}

// cambi: { scelte } o { stella }. Una giornata svuotata si salva lo stesso, così lo
// svuotamento arriva agli altri dispositivi.
function salvaGiornata(data, cambi) {
  const adesso = Date.now();
  const nuova = {
    ...(giornataDel(data) || { id: 'giornata-' + data, tipo: 'giornata', data, scelte: {}, foto: [], creato: adesso }),
    ...cambi,
    modificato: adesso,
  };
  giornate = [...giornate.filter((g) => g.data !== data), nuova];
  registra(nuova);
  disegnaOggi();
}

// Scrive quello che è segnato per un gruppo in un giorno; se è vuoto lo toglie.
function scriviGiornata(data, nomeGruppo, segnato) {
  const giornata = giornataDel(data);
  const scelte = { ...(giornata ? giornata.scelte : {}) };
  if (Object.keys(segnato).length) scelte[nomeGruppo] = segnato;
  else delete scelte[nomeGruppo];
  salvaGiornata(data, { scelte });
}

function cambiaScelta(data, gruppo, opzione) {
  const giornata = giornataDel(data);
  const elenco = (giornata && giornata.scelte[gruppo]) || [];
  scriviGiornata(data, gruppo, elenco.includes(opzione) ? elenco.filter((o) => o !== opzione) : [...elenco, opzione]);
}

// Per scale e conteggi: cambi è { opzione: numero }, dove null toglie il valore.
function cambiaValori(data, gruppo, cambi) {
  const giornata = giornataDel(data);
  const valori = { ...valoriDi(gruppo, giornata && giornata.scelte[gruppo.nome]) };
  for (const [voce, n] of Object.entries(cambi)) {
    if (n === null) delete valori[voce];
    else valori[voce] = n;
  }
  scriviGiornata(data, gruppo.nome, valori);
}

// Per correggere un conteggio, o segnare mezza unità: si scrive il numero.
function scriviConteggio(data, gruppo, voce, attuale) {
  const scritto = prompt(`${voce}: quante?`, numeroLeggibile(attuale || 0));
  if (scritto === null) return;
  const n = Number(scritto.replace(',', '.'));
  if (!(n >= 0)) return;
  cambiaValori(data, gruppo, { [voce]: n || null });
}

// Chiede un nome; restituisce null se non è stato scritto niente.
function chiediNome(domanda) {
  const nome = (prompt(domanda) || '').trim().replace(/\s+/g, ' ');
  return nome ? maiuscolaIniziale(nome) : null;
}

function aggiungiOpzione(data, nomeGruppo) {
  const nome = chiediNome(`Nuova opzione per ${nomeGruppo}`);
  if (nome) segnaOpzione(data, nomeGruppo, nome);
}

// Segna un'opzione in un giorno; se il gruppo non ce l'ha ancora, prima la aggiunge (e da lì
// in poi la ricorda). Una scritta uguale a una che c'è già, maiuscole a parte, è quella.
function segnaOpzione(data, nomeGruppo, nome) {
  const gruppi = gruppiAttuali();
  const gruppo = gruppi.find((g) => g.nome === nomeGruppo);
  const esistente = gruppo && gruppo.opzioni.find((o) => stessoNome(o, nome));
  if (!esistente) {
    // Un gruppo che esiste solo nelle scelte di un giorno (per esempio Altro) entra nell'elenco.
    salvaGruppi(gruppo
      ? gruppi.map((g) => (g === gruppo ? { ...g, opzioni: [...g.opzioni, nome] } : g))
      : [...gruppi, { nome: nomeGruppo, opzioni: [nome] }]);
  }
  const giornata = giornataDel(data);
  const scelta = esistente || nome;
  if (!(giornata && (giornata.scelte[nomeGruppo] || []).includes(scelta))) cambiaScelta(data, nomeGruppo, scelta);
}

// tipo: undefined (a scelte), 'scala' o 'conteggio'
// dentro: il nome del gruppo in cui sta il nuovo (facoltativo)
function nuovoGruppo(tipo, dentro) {
  const nome = chiediNome(tipo === 'scala' ? 'Nome del nuovo gruppo di voti da 1 a 9' : tipo === 'conteggio' ? 'Cosa vuoi contare?' : 'Nome del nuovo gruppo');
  if (!nome) return;
  if (gruppiAttuali().some((g) => stessoNome(g.nome, nome))) {
    alert(`Il gruppo ${nome} esiste già.`);
    return;
  }
  // Un conteggio nuovo conta una cosa sola, col nome del gruppo; altre si aggiungono da Modifica.
  if (tipo === 'conteggio') {
    salvaGruppi([...gruppiAttuali(), { nome, tipo, opzioni: [nome] }]);
    return;
  }
  // Le opzioni si possono scrivere subito, separate da virgole, o aggiungere dopo.
  const domanda = tipo === 'scala'
    ? `Cosa misurare in ${nome}, separate da virgole (per esempio Energia, Serenità)`
    : `Opzioni per ${nome}, separate da virgole (facoltative)`;
  const opzioni = [];
  for (const grezza of (prompt(domanda) || '').split(',')) {
    const opzione = maiuscolaIniziale(grezza.trim().replace(/\s+/g, ' '));
    if (opzione && !opzioni.some((o) => stessoNome(o, opzione))) opzioni.push(opzione);
  }
  salvaGruppi([...gruppiAttuali(), { ...(tipo ? { nome, tipo, opzioni, estremi: {} } : { nome, opzioni }), ...(dentro ? { dentro } : {}) }]);
}

// Una voce in più in un gruppo di slider o di conteggi. In un gruppo di slider può essere
// uno slider da 1 a 9 o una casella dove scrivere un numero (ore dormite...).
function aggiungiVoce(gruppo, numero = false) {
  const domanda = gruppo.tipo === 'conteggio' ? `Cos'altro contare in ${gruppo.nome}?`
    : numero ? `Che numero scrivere in ${gruppo.nome}? (per esempio Ore dormite)` : `Cosa misurare in ${gruppo.nome}?`;
  const nome = chiediNome(domanda);
  if (!nome || gruppo.opzioni.some((o) => stessoNome(o, nome))) return;
  cambiaGruppo(gruppo.nome, (g) => ({ ...g, opzioni: [...g.opzioni, nome], ...(numero ? { numeri: [...(g.numeri || []), nome] } : {}) }));
  if (gruppo.tipo === 'scala' && !numero) cambiaParole(gruppo.nome, nome);
}

const eNumero = (gruppo, voce) => (gruppo.numeri || []).includes(voce);

// In Modifica ogni gruppo ha gli stessi pulsanti per aggiungere: un'opzione, un voto, un numero,
// un conteggio. Se è del tipo del gruppo diventa una sua voce; altrimenti nasce un gruppo nuovo
// che sta dentro questo (o dentro il suo, se questo sta già dentro un altro).
//   cosa: 'opzione', 'voto', 'numero' o 'conteggio'
function aggiungiDentro(gruppo, cosa) {
  const tipo = { opzione: undefined, voto: 'scala', numero: 'scala', conteggio: 'conteggio' }[cosa];
  if (cosa === 'opzione' && !gruppo.tipo) return aggiungiOpzioneAlGruppo(gruppo.nome);
  if (cosa !== 'opzione' && gruppo.tipo === tipo) return aggiungiVoce(gruppo, cosa === 'numero');
  const dentro = (genitoreDi(gruppo) || gruppo).nome;
  if (cosa === 'opzione') return nuovoGruppo(undefined, dentro);
  const nome = chiediNome({
    voto: `Cosa votare in ${gruppo.nome}?`,
    numero: `Che numero scrivere in ${gruppo.nome}? (per esempio Ore dormite)`,
    conteggio: `Cosa contare in ${gruppo.nome}?`,
  }[cosa]);
  if (!nome) return;
  if (gruppiAttuali().some((g) => stessoNome(g.nome, nome))) {
    alert(`C'è già un gruppo che si chiama ${nome}.`);
    return;
  }
  salvaGruppi([...gruppiAttuali(), { nome, tipo, opzioni: [nome], ...(cosa === 'numero' ? { numeri: [nome] } : {}), dentro }]);
}

// Un'opzione nuova nel gruppo, senza segnarla in nessun giorno (in Modifica).
function aggiungiOpzioneAlGruppo(nomeGruppo) {
  const nome = chiediNome(`Nuova opzione per ${nomeGruppo}`);
  if (!nome) return;
  cambiaGruppo(nomeGruppo, (g) => (g.opzioni.some((o) => stessoNome(o, nome)) ? g : { ...g, opzioni: [...g.opzioni, nome] }));
}

// Le parole dei 9 punti di uno slider ('' dove non c'è). I gruppi fatti prima delle parole
// avevano solo `estremi`, cioè le parole di 1 e di 9.
function paroleDi(gruppo, voce) {
  const parole = (gruppo.parole || {})[voce];
  const quante = scalaDi(gruppo).length;
  if (parole) return Array.from({ length: quante }, (_, i) => parole[i] || '');
  const [basso, alto] = (gruppo.estremi || {})[voce] || [];
  return Array.from({ length: quante }, (_, i) => (i === 0 ? basso || '' : i === quante - 1 ? alto || '' : ''));
}

// Si scrivono tutte insieme separate da /, dove i punti senza parola restano vuoti:
// "Distrutto / / / / Normale / / / / Riposatissimo". Con due parole sole sono 1 e 9.
function cambiaParole(nomeGruppo, voce) {
  const gruppo = gruppiAttuali().find((g) => g.nome === nomeGruppo);
  const numeri = scalaDi(gruppo).map((n) => mostraSuScala(n, gruppo));
  const quante = numeri.length;
  const scritte = prompt(`${voce}: le parole per ${numeri.join(', ')}, separate da /. Con due parole sole valgono per ${numeri[0]} e ${numeri[quante - 1]}.`, paroleDi(gruppo, voce).join(' / '));
  if (scritte === null) return;
  let pezzi = scritte.split('/').map((p) => p.trim());
  if (pezzi.length === 2) pezzi = Array.from({ length: quante }, (_, i) => (i === 0 ? pezzi[0] : i === quante - 1 ? pezzi[1] : ''));
  const parole = Array.from({ length: quante }, (_, i) => pezzi[i] || '');
  cambiaGruppo(nomeGruppo, (g) => ({ ...g, parole: { ...g.parole, [voce]: parole } }));
}

// Un gruppo a scelte diventa uno slider o un conteggio col suo nome. I giorni già segnati non
// vengono riscritti: in un conteggio valgono 1, in uno slider resta scritto cosa si era scelto.
function converti(nomeGruppo, tipo) {
  const avviso = tipo === 'conteggio'
    ? `${nomeGruppo} diventa un numero da contare. Le sue opzioni spariscono e nei giorni già segnati vale 1, da correggere a mano.`
    : `${nomeGruppo} diventa un voto da 1 a 9. Le sue opzioni spariscono; nei giorni già segnati resta scritto cosa avevi scelto, finché non scegli un numero.`;
  if (!confirm(avviso)) return;
  cambiaGruppo(nomeGruppo, (g) => ({ nome: g.nome, tipo, opzioni: [g.nome], ...(g.sezione ? { sezione: g.sezione } : {}), ...(g.dentro ? { dentro: g.dentro } : {}) }));
}

// Un gruppo di voti passa a un'altra scala: si scrive "da, a, normale" (per esempio -1, 2, 0).
// I voti già segnati vengono portati sulla nuova in proporzione, passando dalla scala 1–9
// (il minimo resta minimo, il normale normale, il massimo massimo), e i giorni riscritti, così
// il cambio arriva anche al Drive. Delle parole dei punti restano quelle degli estremi.
async function cambiaScala(nomeGruppo) {
  const gruppo = gruppiAttuali().find((g) => g.nome === nomeGruppo);
  const attuale = [minimoDi(gruppo), massimoDi(gruppo), ...(conNormale(gruppo) ? [gruppo.normale] : [])].join(', ');
  const scritta = prompt(`Scala di ${nomeGruppo}: da, a e, se vuoi, il normale (il numero che vuol dire "come al solito"). Per esempio: 1, 4 oppure -1, 2, 0`, attuale);
  if (scritta === null) return;
  const numeri = scritta.replace(/−/g, '-').split(/[,;\s]+/).filter(Boolean).map(Number);
  const [minimo, massimo, normale] = numeri;
  if (numeri.length < 2 || numeri.length > 3 || !numeri.every(Number.isInteger) || minimo >= massimo
    || (normale !== undefined && (normale < minimo || normale > massimo)) || massimo - minimo + 1 > CASELLE_MAX) {
    alert(`Scrivi due o tre numeri interi: da, a e se vuoi il normale, con "da" più piccolo di "a", il normale in mezzo e al massimo ${CASELLE_MAX} numeri in tutto.`);
    return;
  }
  const dopo = { ...gruppo, minimo, massimo, normale: normale ?? null };
  if (descriviScala(dopo) === descriviScala(gruppo)) return;
  const eVoto = (voce) => !eNumero(gruppo, voce);
  const giorni = giornate.filter((g) => {
    const v = g.scelte[nomeGruppo];
    return v && !Array.isArray(v) && Object.keys(v).some(eVoto);
  });
  const converti = (n) => daNove(suNove(n, gruppo), dopo);
  const esempi = [...new Set([minimoDi(gruppo), normaleDi(gruppo), massimoDi(gruppo)])].filter((n) => n !== undefined)
    .map((n) => `${scriviSuScala(n, gruppo)} diventa ${scriviSuScala(converti(n), dopo)}`).join(', ');
  if (giorni.length && !confirm(`${nomeGruppo} passa alla scala ${descriviScala(dopo)}. I voti già segnati (${giorni.length === 1 ? '1 giorno' : giorni.length + ' giorni'}) vengono convertiti in proporzione: ${esempi}. Se vuoi poter tornare indietro, fai prima un backup.`)) return;
  const parole = Object.fromEntries(gruppo.opzioni.filter(eVoto).map((voce) => {
    const vecchie = paroleDi(gruppo, voce);
    const quante = scalaDi(dopo).length;
    return [voce, Array.from({ length: quante }, (_, i) => (i === 0 ? vecchie[0] : i === quante - 1 ? vecchie[vecchie.length - 1] : ''))];
  }));
  cambiaGruppo(nomeGruppo, (g) => ({ ...g, minimo, massimo, normale: normale ?? null, parole: { ...g.parole, ...parole } }));
  const adesso = Date.now();
  for (const g of giorni) {
    const valori = Object.fromEntries(Object.entries(g.scelte[nomeGruppo])
      .map(([voce, n]) => [voce, eVoto(voce) ? converti(n) : n]));
    await salvaPost({ ...g, scelte: { ...g.scelte, [nomeGruppo]: valori }, modificato: adesso });
  }
  if (giorni.length) await ricarica();
}

// Più opzioni diventano una sola: nel gruppo, nei giorni segnati e nei ricordi (umore e tag).
// Giorni e ricordi vengono riscritti, così il cambio arriva anche al Drive.
async function unisciOpzioni(nomeGruppo) {
  const gruppo = gruppiAttuali().find((g) => g.nome === nomeGruppo);
  const scritte = (prompt(`Quali opzioni di ${nomeGruppo} vuoi unire? Scrivile separate da virgole`) || '').split(',').map((o) => o.trim()).filter(Boolean);
  if (!scritte.length) return;
  const unite = gruppo.opzioni.filter((o) => scritte.some((s) => stessoNome(s, o)));
  if (unite.length < 2) {
    alert('Servono almeno due opzioni del gruppo.');
    return;
  }
  const scritto = (prompt(`Con quale nome restano ${unite.join(', ')}?`, unite[0]) || '').trim().replace(/\s+/g, ' ');
  if (!scritto) return;
  const nome = maiuscolaIniziale(scritto);
  const unita = (t) => unite.some((o) => stessoNome(o, t));
  const sostituisci = (elenco) => [...new Set(elenco.map((t) => (unita(t) ? nome : t)))];
  const giorni = giornate.filter((g) => Array.isArray(g.scelte[nomeGruppo]) && g.scelte[nomeGruppo].some(unita));
  const ricordi = posts.filter((p) => (nomeGruppo === GRUPPO_UMORE && p.umore && unita(p.umore)) || p.tags.some(unita));
  if (!confirm(`${unite.join(', ')} diventano ${nome}. Cambiano ${nRicordi(ricordi.length)} e ${giorni.length === 1 ? '1 giorno' : giorni.length + ' giorni'}. Se vuoi poter tornare indietro, fai prima un backup.`)) return;

  cambiaGruppo(nomeGruppo, (g) => ({ ...g, opzioni: sostituisci(g.opzioni) }));
  const adesso = Date.now();
  for (const g of giorni) await salvaPost({ ...g, scelte: { ...g.scelte, [nomeGruppo]: sostituisci(g.scelte[nomeGruppo]) }, modificato: adesso });
  for (const p of ricordi) {
    const umore = nomeGruppo === GRUPPO_UMORE && p.umore && unita(p.umore) ? nome : p.umore;
    await salvaPost({ ...p, umore, tags: sostituisci(p.tags), modificato: adesso });
  }
  await ricarica();
}

// Togliere un gruppo o un'opzione non tocca i giorni già segnati.
function togliOpzione(nomeGruppo, opzione) {
  salvaGruppi(gruppiAttuali().map((g) => (g.nome === nomeGruppo ? { ...g, opzioni: g.opzioni.filter((o) => o !== opzione) } : g)));
}

function togliGruppo(nomeGruppo) {
  if (!confirm(`Togliere ${nomeGruppo}? I giorni già segnati restano com'erano.`)) return;
  salvaGruppi(gruppiAttuali().filter((g) => g.nome !== nomeGruppo));
}

function nuovaSezione() {
  const nome = chiediNome('Nome della nuova sezione');
  if (!nome) return;
  if ([...sezioniAttuali(), SEZIONE_ALTRO].some((s) => stessoNome(s, nome))) {
    alert(`La sezione ${nome} esiste già.`);
    return;
  }
  salvaImpostazioni({ sezioni: [...sezioniAttuali(), nome] });
}

function togliSezione(nome) {
  if (!confirm(`Togliere la sezione ${nome}? I suoi gruppi restano e passano in un'altra sezione.`)) return;
  salvaImpostazioni({ sezioni: sezioniAttuali().filter((s) => s !== nome) });
}

// Un'opzione segnata da un ricordo si cambia da lì: se i ricordi sono più d'uno, si va al giorno.
function apriRicordiCollegati(data, ricordi) {
  if (ricordi.length === 1) apriModulo(ricordi[0]);
  else vaiAlGiorno(data);
}

// La freccetta (in style.css) che guarda in giù, o in su quando la cosa è aperta
const classeFreccetta = (aperto) => 'freccetta' + (aperto ? ' su' : '');

function apriOChiudi(insieme, nome) {
  if (insieme.has(nome)) insieme.delete(nome);
  else insieme.add(nome);
  disegnaOggi();
}

// In Modifica, sotto il nome del gruppo: dove sta, in cosa si trasforma, e come toglierlo.
function disegnaComandiGruppo(gruppo) {
  const inElenco = gruppiAttuali().some((g) => g.nome === gruppo.nome);
  // Dove sta: in una sezione, o dentro un altro gruppo (uno che non sta già dentro un altro,
  // e solo se questo non ne contiene a sua volta).
  const haDentro = gruppiAttuali().some((g) => g.dentro === gruppo.nome);
  const ospiti = haDentro ? [] : gruppiAttuali().filter((g) => g.nome !== gruppo.nome && !genitoreDi(g));
  const sezione = el('select', {
    ariaLabel: 'Dove sta',
    onchange: (e) => {
      const [tipo, nome] = [e.target.value[0], e.target.value.slice(2)];
      cambiaGruppo(gruppo.nome, ({ dentro, ...g }) => (tipo === 'g' ? { ...g, dentro: nome } : { ...g, sezione: nome }));
    },
  }, ...[...sezioniAttuali(), SEZIONE_ALTRO].map((s) => el('option', { value: 's:' + s, textContent: 'In ' + s })),
  ...ospiti.map((g) => el('option', { value: 'g:' + g.nome, textContent: 'Dentro ' + nomeMostrato(g) })));
  const genitore = genitoreDi(gruppo);
  sezione.value = genitore ? 'g:' + genitore.nome : 's:' + sezioneDi(gruppo);
  const pulsante = (testo, azione) => el('button', { type: 'button', className: 'btn-testo', textContent: testo, onclick: azione });
  const aScelte = !gruppo.tipo && gruppo.nome !== GRUPPO_UMORE;
  const scala = pulsante('Scala: ' + descriviScala(gruppo), () => cambiaScala(gruppo.nome).catch(mostraErrore));
  return el('div', { className: 'gruppo-comandi' },
    inElenco ? sezione : '',
    inElenco && gruppo.tipo === 'scala' && gruppo.opzioni.some((v) => !eNumero(gruppo, v)) ? scala : '',
    inElenco && gruppo.tipo === 'scala' && gruppo.opzioni.some((v) => !eNumero(gruppo, v))
      ? pulsante(gruppo.contrario ? 'Più alto = peggio' : 'Più alto = meglio', () => alternaContrario(gruppo.nome))
      : '',
    aScelte ? pulsante('Diventa voto 1–9', () => converti(gruppo.nome, 'scala')) : '',
    aScelte ? pulsante('Diventa conteggio', () => converti(gruppo.nome, 'conteggio')) : '',
    !gruppo.tipo && inElenco ? pulsante('Unisci opzioni', () => unisciOpzioni(gruppo.nome)) : '',
    // Un elenco lungo (persone, eventi) si mostra col campo di ricerca invece che tutto intero.
    aScelte && inElenco ? pulsante(gruppo.ricerca ? 'Con ricerca: sì' : 'Con ricerca: no', () => cambiaGruppo(gruppo.nome, ({ ricerca, ...g }) => (ricerca ? g : { ...g, ricerca: true }))) : '',
    pulsante('Togli gruppo', () => togliGruppo(gruppo.nome)));
}

// Fuori da Modifica ogni gruppo ha un "+" per aggiungere al volo una cosa del suo tipo: nei gruppi
// a scelte sta tra le opzioni (disegnaScelte, e l'opzione nuova si segna subito), negli altri qui
// sotto: un voto, un conteggio, o un numero se il gruppo ha solo numeri (Ore dormite).
function disegnaAggiungiAlVolo(gruppo) {
  if (!gruppo.tipo || !gruppiAttuali().some((g) => g.nome === gruppo.nome)) return '';
  const cosa = gruppo.tipo === 'conteggio' ? 'conteggio' : gruppo.opzioni.every((v) => eNumero(gruppo, v)) ? 'numero' : 'voto';
  return el('div', { className: 'chips gruppo-aggiungi' },
    el('button', { type: 'button', className: 'chip chip-aggiungi', textContent: '+', ariaLabel: 'Aggiungi a ' + gruppo.nome, onclick: () => aggiungiDentro(gruppo, cosa) }));
}

// In Modifica, in fondo a ogni gruppo: gli stessi pulsanti per tutti (vedi aggiungiDentro).
function disegnaAggiungi(gruppo) {
  if (!gruppiAttuali().some((g) => g.nome === gruppo.nome) || gruppo.nome === GRUPPO_UMORE) return '';
  const aggiungi = (testo, cosa) => el('button', { type: 'button', className: 'chip chip-aggiungi', textContent: testo, onclick: () => aggiungiDentro(gruppo, cosa) });
  return el('div', { className: 'chips gruppo-aggiungi' },
    aggiungi('+ Opzione', 'opzione'), aggiungi('+ Voto', 'voto'), aggiungi('+ Numero', 'numero'), aggiungi('+ Conteggio', 'conteggio'));
}

// figli: i gruppi che stanno dentro questo, disegnati nel suo riquadro dopo le sue voci.
function disegnaGruppo(data, gruppo, scelte, figli = []) {
  // Le scelte da chiuse stanno su una riga; slider e conteggi sono sempre aperti (li chiude la sezione).
  const aperto = modificaGruppi || gruppiAperti.has(gruppo.nome) || !!gruppo.tipo || !!gruppo.ricerca;
  const freccia = el('button', { type: 'button', className: classeFreccetta(aperto), ariaLabel: 'Mostra o nascondi le opzioni', onclick: () => apriOChiudi(gruppiAperti, gruppo.nome) });
  // Un gruppo che fa da voce dell'altro non ha titolo: è una riga come le voci.
  if (eVoceDentro(gruppo) && modificaGruppi) return disegnaVoceDentroInModifica(gruppo);
  const testa = eVoceDentro(gruppo) ? '' : el('div', { className: 'gruppo-testa' }, titoloConIcona('h3', gruppo.nome, nomeMostrato(gruppo)));
  if (!modificaGruppi && !gruppo.tipo && !gruppo.ricerca) testa.append(freccia);
  const contenuto = gruppo.tipo === 'scala' ? disegnaScale(data, gruppo, scelte)
    : gruppo.tipo === 'conteggio' ? disegnaConteggi(data, gruppo, scelte)
    : disegnaScelte(data, gruppo, scelte, aperto);
  const corpo = corpoDelGruppo(data, gruppo, scelte, figli, contenuto);
  return el('div', {
    className: `gruppo gruppo-${gruppo.tipo || 'scelte'}${aperto ? '' : ' chiuso'}`,
    // Toccare il gruppo fuori dai pulsanti fa lo stesso della freccia.
    onclick: (e) => {
      if (!modificaGruppi && freccia.isConnected && !freccia.hidden && !e.target.closest('button')
        && e.target.closest('.gruppo') === e.currentTarget) apriOChiudi(gruppiAperti, gruppo.nome);
    },
  }, testa, corpo);
}

// In Modifica, un gruppo che fa da voce dell'altro: una riga col nome (e la sua icona), la scala,
// le parole, il verso e la × per toglierlo, come le voci dei gruppi di voti.
function disegnaVoceDentroInModifica(gruppo) {
  const pulsante = (testo, azione) => el('button', { type: 'button', className: 'btn-testo', textContent: testo, onclick: azione });
  const voto = gruppo.tipo === 'scala' && !eNumero(gruppo, gruppo.nome);
  const tipo = gruppo.tipo === 'conteggio' ? ' (conteggio)' : eNumero(gruppo, gruppo.nome) ? ' (numero)' : '';
  return el('div', { className: 'voce voce-dentro' },
    titoloConIcona('span', gruppo.nome, gruppo.nome + tipo, { className: 'voce-nome' }),
    voto ? pulsante('Scala: ' + descriviScala(gruppo), () => cambiaScala(gruppo.nome).catch(mostraErrore)) : '',
    voto ? pulsante('Parole', () => cambiaParole(gruppo.nome, gruppo.nome)) : '',
    voto ? pulsante(gruppo.contrario ? 'Più alto = peggio' : 'Più alto = meglio', () => alternaContrario(gruppo.nome)) : '',
    el('button', { type: 'button', className: 'btn-testo', textContent: '×', ariaLabel: 'Togli ' + gruppo.nome, onclick: () => togliGruppo(gruppo.nome) }));
}

// Più alto è peggio (Ansia), o meglio: cambia solo colori e benessere, i voti segnati restano.
function alternaContrario(nomeGruppo) {
  cambiaGruppo(nomeGruppo, ({ contrario, ...g }) => (contrario ? g : { ...g, contrario: true }));
}

// Quello che sta sotto il nome di un gruppo: comandi, voci e gruppi che stanno dentro. Nei gruppi
// principali ha a sinistra una linea (.gruppo-corpo.principale), in quelli dentro no.
// I pulsanti per aggiungere ci sono una volta sola, in fondo al gruppo principale (dopo quelli
// che stanno dentro): quello che si aggiunge da un gruppo dentro finisce comunque nel principale.
function corpoDelGruppo(data, gruppo, scelte, figli, contenuto) {
  const principale = !genitoreDi(gruppo);
  return el('div', { className: 'gruppo-corpo' + (principale ? ' principale' : '') },
    modificaGruppi ? disegnaComandiGruppo(gruppo) : '', contenuto,
    figli.length ? el('div', { className: 'gruppo-dentro' }, ...figli.map((f) => disegnaGruppo(data, f, scelte))) : '',
    !principale ? '' : modificaGruppi ? disegnaAggiungi(gruppo) : disegnaAggiungiAlVolo(gruppo));
}

function disegnaScelte(data, gruppo, scelte, aperto) {
  const collegate = scelteDaRicordi(data).get(gruppo.nome) || new Map();
  const scelteQui = [...new Set([...collegate.keys(), ...(scelte[gruppo.nome] || [])])];
  if (gruppo.nome === GRUPPO_EVENTI && !modificaGruppi) return disegnaEventiOggi(data);
  if (gruppo.ricerca && !modificaGruppi) return disegnaRicerca(data, gruppo, scelteQui, collegate);
  // Da chiuso si vede una riga sola: le opzioni scelte stanno davanti, così restano visibili.
  const opzioni = aperto
    ? [...new Set([...gruppo.opzioni, ...scelteQui])]
    : [...new Set([...scelteQui, ...gruppo.opzioni])];
  // In Modifica ogni opzione ha due pulsanti: l'icona, da cambiare, e il nome con ×, per toglierla.
  return el('div', { className: 'chips' },
    ...opzioni.map((o) => (modificaGruppi
      ? el('span', { className: 'chip chip-modifica' },
        pulsanteIcona(o),
        el('button', { type: 'button', textContent: o + ' ×', ariaLabel: 'Togli ' + o, onclick: () => togliOpzione(gruppo.nome, o) }))
      : el('button', {
        type: 'button',
        className: 'chip' + (scelteQui.includes(o) ? ' attivo' : '') + (collegate.has(o) ? ' collegato' : ''),
        textContent: conIcona(o) + (collegate.has(o) ? ' ↗' : ''),
        onclick: () => {
          if (collegate.has(o)) apriRicordiCollegati(data, collegate.get(o));
          else cambiaScelta(data, gruppo.nome, o);
        },
      }))),
    modificaGruppi ? '' : el('button', { type: 'button', className: 'chip chip-aggiungi', textContent: '+', ariaLabel: 'Nuova opzione', onclick: () => aggiungiOpzione(data, gruppo.nome) }),
  );
}

// Un gruppo con `ricerca` (Eventi, Persone) ha opzioni che crescono sempre: invece di mostrarle
// tutte mostra quelle scelte nel giorno e un campo dove scrivere. Scrivendo propone quelle che
// ci sono già (a campo vuoto le più usate); Invio, o "+ …", ne aggiunge una nuova.
function disegnaRicerca(data, gruppo, scelteQui, collegate) {
  // Si propongono prima quelle scelte più spesso (le persone che si vedono di più sono a un
  // tocco), a pari volte le più recenti. Gli eventi capitano una volta: lì vince la più recente.
  const volte = new Map();
  const ultima = new Map();
  for (const g of giornate) for (const o of (Array.isArray(g.scelte[gruppo.nome]) ? g.scelte[gruppo.nome] : [])) {
    volte.set(o, (volte.get(o) || 0) + 1);
    if (!(ultima.get(o) >= g.data)) ultima.set(o, g.data);
  }
  const candidate = [...gruppo.opzioni].sort((a, b) => (volte.get(b) || 0) - (volte.get(a) || 0)
    || (ultima.get(b) || '').localeCompare(ultima.get(a) || '') || a.localeCompare(b, 'it'));
  const campo = el('input', {
    type: 'text',
    className: 'ricerca-campo',
    placeholder: gruppo.opzioni.length ? 'Cerca o scrivi…' : 'Scrivi e premi Invio',
    autocomplete: 'off',
    autocapitalize: 'sentences',
    enterKeyHint: 'done',
  });
  const proposte = el('div', { className: 'chips suggeriti' });
  const scegli = (nome) => { if (nome.trim()) segnaOpzione(data, gruppo.nome, maiuscolaIniziale(nome.trim().replace(/\s+/g, ' '))); };
  const aggiorna = () => {
    const cercato = campo.value.trim();
    const trovate = candidate.filter((o) => !scelteQui.includes(o) && (!cercato || o.toLowerCase().includes(cercato.toLowerCase())));
    const nuova = cercato && !gruppo.opzioni.some((o) => stessoNome(o, cercato));
    proposte.replaceChildren(
      ...trovate.slice(0, cercato ? 8 : 6).map((o) => el('button', { type: 'button', className: 'chip', textContent: conIcona(o), onclick: () => scegli(o) })),
      nuova ? el('button', { type: 'button', className: 'chip chip-nuova', textContent: '+ ' + maiuscolaIniziale(cercato), onclick: () => scegli(cercato) }) : '');
  };
  campo.oninput = aggiorna;
  campo.onkeydown = (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const cercato = campo.value.trim();
    // Invio prende quella che c'è già se ne resta una sola che corrisponde; se no ne scrive una nuova.
    const trovate = candidate.filter((o) => o.toLowerCase().includes(cercato.toLowerCase()));
    scegli(trovate.length === 1 && !gruppo.opzioni.some((o) => stessoNome(o, cercato)) ? trovate[0] : cercato);
  };
  aggiorna();
  return el('div', { className: 'ricerca' },
    scelteQui.length ? el('div', { className: 'chips' }, ...scelteQui.map((o) => el('button', {
      type: 'button',
      className: 'chip attivo' + (collegate.has(o) ? ' collegato' : ''),
      textContent: conIcona(o) + (collegate.has(o) ? ' ↗' : ' ×'),
      ariaLabel: collegate.has(o) ? o : 'Togli ' + o,
      onclick: () => (collegate.has(o) ? apriRicordiCollegati(data, collegate.get(o)) : cambiaScelta(data, gruppo.nome, o)),
    }))) : '',
    campo,
    proposte);
}

// In Modifica: le voci di un gruppo di slider o di conteggi, da togliere o aggiungere.
function disegnaVociInModifica(gruppo) {
  return el('div', { className: 'voci' },
    ...gruppo.opzioni.map((voce) => el('div', { className: 'voce' },
      titoloConIcona('span', voce, voce + (eNumero(gruppo, voce) ? ' (numero)' : ''), { className: 'voce-nome' }),
      gruppo.tipo === 'scala' && !eNumero(gruppo, voce)
        ? el('button', { type: 'button', className: 'btn-testo', textContent: 'Parole', ariaLabel: 'Le parole dei punti da 1 a 9', onclick: () => cambiaParole(gruppo.nome, voce) })
        : '',
      el('button', { type: 'button', className: 'btn-testo', textContent: '×', ariaLabel: 'Togli', onclick: () => togliOpzione(gruppo.nome, voce) }))),
  );
}

// Un voto da 1 a 9: sopra il nome e il numero scelto, sotto nove caselle colorate dal rosso
// (1) al verde (9). Toccare una casella la sceglie, toccare quella scelta la toglie; il numero
// scelto prende il colore della sua casella. Serve in Oggi e nei voti dell'archivio.
//   parole: le parole dei numeri, in ordine ('' dove non c'è): quella scelta compare accanto al nome
//   scegli(n), togli(): chiamate al tocco
//   apri(): se c'è, il valore non si cambia qui (viene dall'archivio, da `da`) e toccare apre
//   scala: { minimo, massimo, normale } (da 1 a 9 se non si dice)
//   base: il numero che risulta scelto finché non se ne segna uno (in Oggi quello che vale zero
//     punti); si vede soltanto, nei dati non si scrive. Senza, nessuna casella è scelta.
function creaVoto({ nome, valore: segnatoQui, parole, scegli, togli, apri, da = '', scala = SCALA_BASE, base }) {
  const valore = segnatoQui ?? base; // ?? e non ||: 0 è un voto vero
  const segnato = valore !== undefined && valore !== null;
  const numeri = scalaDi(scala);
  // Con le parole, nelle caselle si leggono quelle (il numero dove una casella non ne ha), e il
  // voto scelto compare accanto al nome; senza, i numeri e la parola scelta accanto al nome.
  const conParole = parole.some(Boolean);
  const dettaglio = apri ? 'da ' + da : (!conParole && segnato && parole[valore - minimoDi(scala)]) || '';
  return el('div', { className: 'voto' },
    el('div', { className: 'voto-nome' },
      el('span', { textContent: nome }),
      dettaglio ? el('span', { className: 'voto-parola', textContent: dettaglio }) : ''),
    segnato
      ? el('span', { className: 'voto-valore tinta', style: `--n: ${suNove(valore, scala)}`, textContent: mostraSuScala(valore, scala) + (apri ? ' ↗' : '') })
      : el('span'),
    el('div', { className: 'voto-caselle' + (conParole ? ' con-parole' : ''), style: `--caselle: ${numeri.length}` }, ...numeri.map((n, i) => el('button', {
      type: 'button',
      className: 'voto-casella tinta' + (n === valore ? ' scelta' : ''),
      style: `--n: ${suNove(n, scala)}`,
      textContent: (conParole && parole[i]) || mostraSuScala(n, scala),
      ariaLabel: `${nome}: ${mostraSuScala(n, scala)}${parole[i] ? ' ' + parole[i] : ''}`,
      onclick: apri || (() => (n === segnatoQui ? togli() : scegli(n))),
    }))),
    !conParole && (parole[0] || parole[numeri.length - 1])
      ? el('div', { className: 'scala-estremi' }, el('span', { textContent: parole[0] }), el('span', { textContent: parole[numeri.length - 1] }))
      : '');
}

function disegnaVoto(data, gruppo, voce, valore, post) {
  return creaVoto({
    nome: nomeSullaRiga(gruppo, voce),
    valore,
    parole: paroleDi(gruppo, voce),
    scala: gruppo,
    base: normaleDi(gruppo),
    scegli: (n) => cambiaValori(data, gruppo, { [voce]: n }),
    togli: () => cambiaValori(data, gruppo, { [voce]: null }),
    // Il valore viene da una voce dell'archivio: si cambia da lì.
    apri: post ? () => apriModulo(post) : null,
    da: post ? post.raccolta : '',
  });
}

// Una casella dove si scrive un numero, anche con la virgola (7,5 ore). Vuota toglie il valore.
function disegnaCasella(data, gruppo, voce, valore) {
  return el('label', { className: 'voce' },
    el('span', { className: 'voce-nome', textContent: nomeSullaRiga(gruppo, voce) }),
    el('input', {
      type: 'text',
      inputMode: 'decimal',
      className: 'casella-numero',
      placeholder: '–',
      value: valore === undefined ? '' : numeroLeggibile(valore),
      onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
      onchange: (e) => {
        const scritto = e.target.value.trim();
        const n = Number(scritto.replace(',', '.'));
        if (!scritto) cambiaValori(data, gruppo, { [voce]: null });
        else if (n >= 0) cambiaValori(data, gruppo, { [voce]: n });
        else disegnaOggi(); // non è un numero: torna quello di prima
      },
    }));
}

function disegnaScale(data, gruppo, scelte) {
  if (modificaGruppi) return disegnaVociInModifica(gruppo);
  // Un voto dell'archivio vale più di quello segnato a mano, e si cambia da lì.
  const daArchivio = valoriDaArchivio(data, gruppo.nome);
  const segnato = scelte[gruppo.nome];
  const valori = { ...valoriDi(gruppo, segnato) };
  for (const [voce, post] of daArchivio) valori[voce] = daNove(votoDi(post), gruppo);
  const voci = [...new Set([...gruppo.opzioni, ...Object.keys(valori)])];
  return el('div', { className: 'voci' },
    // Un gruppo appena diventato slider: nei giorni di prima resta cosa si era scelto.
    Array.isArray(segnato) && segnato.length ? el('p', { className: 'nota', textContent: 'Segnato prima: ' + segnato.join(', ') }) : '',
    ...voci.map((v) => (eNumero(gruppo, v)
      ? disegnaCasella(data, gruppo, v, valori[v])
      : disegnaVoto(data, gruppo, v, valori[v], daArchivio.get(v)))),
  );
}

function disegnaConteggi(data, gruppo, scelte) {
  if (modificaGruppi) return disegnaVociInModifica(gruppo);
  const valori = valoriDi(gruppo, scelte[gruppo.nome]);
  const voci = [...new Set([...gruppo.opzioni, ...Object.keys(valori)])];
  return el('div', { className: 'voci' },
    ...voci.map((v) => el('div', { className: 'voce' },
      el('span', { className: 'voce-nome', textContent: nomeSullaRiga(gruppo, v) }),
      el('button', {
        type: 'button',
        className: 'conta-pulsante',
        textContent: '−',
        ariaLabel: 'Uno in meno',
        disabled: !valori[v],
        onclick: () => cambiaValori(data, gruppo, { [v]: valori[v] > 1 ? valori[v] - 1 : null }),
      }),
      el('button', {
        type: 'button',
        className: 'conta-valore' + (valori[v] ? ' attivo' : ''),
        textContent: numeroLeggibile(valori[v] || 0),
        ariaLabel: 'Scrivi il numero',
        onclick: () => scriviConteggio(data, gruppo, v, valori[v]),
      }),
      el('button', {
        type: 'button',
        className: 'conta-pulsante',
        textContent: '+',
        ariaLabel: 'Uno in più',
        onclick: () => cambiaValori(data, gruppo, { [v]: (valori[v] || 0) + 1 }),
      }))),
  );
}

// Una sezione (Salute mentale...) è un riquadro col suo colore che contiene dei gruppi.
// Da chiusa mostra una riga con quello che è segnato; toccandola si apre.
function disegnaSezione(data, nome, gruppiSezione, scelte, posizione) {
  const aperta = modificaGruppi || sezioniAperte.has(nome);
  const tutte = scelteDelGiorno(data);
  const riassunto = testoScelte(Object.fromEntries(gruppiSezione.filter((g) => g.nome in tutte).map((g) => [g.nome, tutte[g.nome]])));
  const testa = el('div', { className: 'sezione-testa' },
    titoloConIcona('h2', nome),
    modificaGruppi
      ? (nome !== SEZIONE_ALTRO ? el('button', { type: 'button', className: 'btn-testo', textContent: 'Togli sezione', onclick: () => togliSezione(nome) }) : '')
      : el('span', { className: classeFreccetta(aperta) }));
  return el('section', {
    className: `sezione colore-${posizione % COLORI_GRUPPI}${aperta ? '' : ' chiusa'}`,
    onclick: (e) => {
      if (!modificaGruppi && !e.target.closest('button, input, select, .gruppo')) apriOChiudi(sezioniAperte, nome);
    },
  }, testa,
    ...(aperta
      ? gruppiSezione.filter((g) => !genitoreDi(g))
        .map((g) => disegnaGruppo(data, g, scelte, gruppiSezione.filter((f) => genitoreDi(f) && genitoreDi(f).nome === g.nome)))
      : [el('p', { className: 'sezione-riassunto', textContent: riassunto || 'Niente segnato' })]));
}

// In Oggi, il giorno prima (-1) o dopo (+1); mai oltre oggi. La pagina entra dal lato giusto.
function spostaGiorno(giorni) {
  const data = giornoMostrato || oggi();
  const d = new Date(data + 'T00:00');
  d.setDate(d.getDate() + giorni);
  const nuova = dataDa(d.getFullYear(), d.getMonth(), d.getDate());
  if (nuova > oggi()) return;
  giornoMostrato = nuova === oggi() ? null : nuova;
  disegnaOggi();
  const pagina = $('pagina-oggi');
  pagina.classList.remove('entra-da-destra', 'entra-da-sinistra');
  void pagina.offsetWidth; // così l'animazione riparte anche se la classe è la stessa
  pagina.classList.add(giorni > 0 ? 'entra-da-destra' : 'entra-da-sinistra');
}

// Lo swipe in Oggi: verso destra il giorno prima, verso sinistra il giorno dopo. Conta solo un
// movimento deciso e più orizzontale che verticale, e non dentro a cose che si scorrono di lato.
let inizioSwipe = null;
$('pagina-oggi').addEventListener('touchstart', (e) => {
  const t = e.touches[0];
  const dalBordo = t.clientX < 24 || t.clientX > window.innerWidth - 24; // lì c'è il gesto "indietro" del sistema
  inizioSwipe = e.touches.length === 1 && !dalBordo && !e.target.closest('input, textarea, select, .chips, .ricordo-foto')
    ? { x: t.clientX, y: t.clientY, quando: Date.now() } : null;
}, { passive: true });
$('pagina-oggi').addEventListener('touchend', (e) => {
  if (!inizioSwipe || modificaGruppi) return;
  const t = e.changedTouches[0];
  const [dx, dy] = [t.clientX - inizioSwipe.x, t.clientY - inizioSwipe.y];
  const veloce = Date.now() - inizioSwipe.quando < 600;
  inizioSwipe = null;
  if (veloce && Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 2) spostaGiorno(dx > 0 ? -1 : 1);
}, { passive: true });

function disegnaOggi() {
  riassuntiPronti = new Map();
  const data = giornoMostrato || oggi();
  const giornata = giornataDel(data);
  const scelte = giornata ? giornata.scelte : {};
  // Anche i gruppi tolti dall'elenco si vedono, nei giorni in cui erano stati scelti.
  const gruppi = [...gruppiAttuali()];
  const nomiSegnati = [...Object.keys(scelte), ...scelteDaRicordi(data).keys()];
  for (const nome of nomiSegnati) if (!gruppi.some((g) => g.nome === nome)) gruppi.push(gruppoChiamato(nome, scelte[nome]));
  const perSezione = new Map([...sezioniAttuali(), SEZIONE_ALTRO].map((s) => [s, []]));
  for (const g of gruppi) perSezione.get(sezioneDi(g)).push(g);

  $('pagina-oggi').replaceChildren(
    el('div', { className: 'oggi-giorno' },
      el('button', { type: 'button', className: 'btn-testo', textContent: '‹', ariaLabel: 'Giorno prima', onclick: () => spostaGiorno(-1) }),
      el('div', { className: 'oggi-titolo' },
        el('h2', { textContent: data === oggi() ? 'Oggi' : dataLeggibile(data) }),
        el('button', {
          type: 'button',
          className: 'btn-testo btn-stella' + (giornataBella(data) ? ' attiva' : ''),
          textContent: giornataBella(data) ? '★' : '☆',
          ariaLabel: 'Giornata particolarmente bella',
          onclick: () => salvaGiornata(data, { stella: !giornataBella(data) }),
        })),
      el('button', { type: 'button', className: 'btn-testo', textContent: '›', ariaLabel: 'Giorno dopo', disabled: data >= oggi(), onclick: () => spostaGiorno(1) }),
    ),
    disegnaPunteggioOggi(data),
    // Le sezioni vuote si vedono solo in Modifica, per poterci spostare dei gruppi.
    ...[...perSezione]
      .filter(([nome, gruppiSezione]) => gruppiSezione.length || (modificaGruppi && nome !== SEZIONE_ALTRO))
      .map(([nome, gruppiSezione], i) => disegnaSezione(data, nome, gruppiSezione, scelte, i)),
    el('div', { className: 'oggi-azioni' },
      modificaGruppi
        ? el('div', { className: 'nuovi-gruppi' },
          el('button', { type: 'button', className: 'btn-secondario', textContent: '+ Nuova sezione', onclick: nuovaSezione }),
          el('button', { type: 'button', className: 'btn-secondario', textContent: '+ Nuovo gruppo', onclick: () => nuovoGruppo() }),
          el('button', { type: 'button', className: 'btn-secondario', textContent: '+ Nuovi voti 1–9', onclick: () => nuovoGruppo('scala') }),
          el('button', { type: 'button', className: 'btn-secondario', textContent: '+ Nuovo conteggio', onclick: () => nuovoGruppo('conteggio') }))
        : '',
      el('button', {
        type: 'button',
        className: 'btn-secondario btn-modifica-gruppi',
        textContent: modificaGruppi ? 'Fine' : 'Modifica\nGruppi',
        onclick: () => { modificaGruppi = !modificaGruppi; disegnaOggi(); },
      }),
    ),
  );

  // La freccia serve solo se le opzioni non stanno in una riga: lo si sa dopo averle disegnate.
  for (const gruppo of $('pagina-oggi').querySelectorAll('.gruppo-scelte.chiuso')) {
    const chips = gruppo.querySelector(':scope > .gruppo-corpo > .chips');
    gruppo.querySelector(':scope > .gruppo-testa > .freccetta').hidden = chips.scrollHeight <= chips.clientHeight + 1;
  }
}

// ---------------------------------------------------------------------------
// Home
//
// La pagina che si apre per prima. Mostra un periodo che finisce ieri (oggi è ancora da
// riempire): gli ultimi 7 giorni, e con un tocco gli ultimi 30 o l'anno; i riquadri restano
// gli stessi. In cima il benessere (i punti del giorno rispetto al normale, vedi
// benessereDi) con le sue colonne; poi uno
// scomparto per ogni sezione di Oggi, che si apre col tocco (vedi "Gli scomparti"); in fondo i
// giorni registrati. In Impostazioni si sceglie cosa conta nel benessere e cosa è nascosto.
// ---------------------------------------------------------------------------

const NIENTE = 'Niente'; // un'opzione che vuol dire "non l'ho fatto": non conta come fatta

const media = (numeri) => numeri.reduce((a, b) => a + b, 0) / numeri.length;
const arrotonda = (n) => Math.round(n * 10) / 10;

// Le date da `da` ad `a` comprese, 'AAAA-MM-GG'
function giorniTra(da, a) {
  const giorni = [];
  for (const d = new Date(da + 'T00:00'); ; d.setDate(d.getDate() + 1)) {
    const data = dataDa(d.getFullYear(), d.getMonth(), d.getDate());
    if (data > a) return giorni;
    giorni.push(data);
  }
}

function giornoPrima(data) {
  const d = new Date(data + 'T00:00');
  d.setDate(d.getDate() - 1);
  return dataDa(d.getFullYear(), d.getMonth(), d.getDate());
}

// Quello che è segnato in un giorno, messo in ordine per la Home:
//   umori: ['Sereno'], fatte: [[gruppo, opzione]], voti: [[gruppo, [[voce, voto]]]],
//   numeri: [[voce, numero]], conteggi: [[gruppo, totale]]
function riassuntoDelGiorno(data) {
  const scelte = scelteDelGiorno(data);
  const nomi = [...gruppiAttuali().map((g) => g.nome).filter((n) => n in scelte), ...Object.keys(scelte)];
  const r = { umori: [], fatte: [], voti: [], numeri: [], conteggi: [] };
  for (const nome of new Set(nomi)) {
    const segnato = scelte[nome];
    const gruppo = gruppoChiamato(nome, segnato);
    if (!gruppo.tipo) {
      if (!Array.isArray(segnato)) continue;
      if (nome === GRUPPO_UMORE) r.umori.push(...segnato);
      else r.fatte.push(...segnato.filter((o) => !stessoNome(o, NIENTE)).map((o) => [gruppo, o]));
      continue;
    }
    if (Array.isArray(segnato) && gruppo.tipo === 'scala') continue; // le parole di prima di un voto
    const valori = Object.entries(valoriDi(gruppo, segnato));
    if (gruppo.tipo === 'conteggio') {
      if (valori.length) r.conteggi.push([gruppo, valori.reduce((t, [, n]) => t + n, 0)]);
      continue;
    }
    const voti = valori.filter(([v]) => !eNumero(gruppo, v));
    if (voti.length) r.voti.push([gruppo, voti]);
    r.numeri.push(...valori.filter(([v]) => eNumero(gruppo, v)));
  }
  return r;
}

// Il peso di un voto nel benessere, scelto in Impostazioni (`impostazioniGruppi.pesi`, per
// "gruppo/voce"): 0 non conta, 1 (quello di partenza) normale, 2 doppio, 3 triplo.
const PESI = [0, 1, 2, 3];
const PESO_NORMALE = 1;
const chiavePeso = (gruppo, voce) => gruppo + '/' + voce;
function pesoDi(gruppo, voce) {
  const pesi = (impostazioniGruppi && impostazioniGruppi.pesi) || {};
  const chiave = chiavePeso(gruppo, voce);
  return chiave in pesi ? pesi[chiave] : PESO_NORMALE;
}

// Il benessere è a punti, senza conversioni: ogni voto conta quanti passi è lontano dal suo
// normale (Felicità 7 → +2, Salute −1 → −1, Ansia 2 → −2 perché è al contrario), per il suo
// peso. Una voce non segnata vale 0, cioè "come al solito": una giornata normale fa 0, e si
// segnano solo le differenze. Contano solo i gruppi messi nel benessere (postoInHome) e le
// scale con un normale (quelle pari senza normale non sanno dov'è lo zero).
function puntiDi(n, scala) {
  const zero = normaleDi(scala);
  if (zero === undefined) return undefined;
  return scala.contrario ? zero - n : n - zero;
}

// La somma dei punti di un giorno; undefined se non c'è nessun voto che conta.
function benessereDi(riassunto) {
  let somma;
  for (const [gruppo, voti] of riassunto.voti) {
    if (postoInHome(gruppo) !== 'benessere') continue;
    for (const [voce, n] of voti) {
      const punti = puntiDi(n, gruppo);
      if (punti !== undefined) somma = (somma || 0) + punti * pesoDi(gruppo.nome, voce);
    }
  }
  return somma;
}

// ---------------------------------------------------------------------------
// Il gioco: punti per quello che si fa, extra, moltiplicatori, livelli
//
// Il punteggio di un giorno = come sto (benessereDi, i voti) + quello che ho fatto. Quello che ho
// fatto vale i punti scelti in Impostazioni (`impostazioniGruppi.gioco`), mai negativi (scelta di
// Simone: niente punti tolti per i vizi):
//   punti: { 'Gruppo': n, 'Gruppo/opzione': n }  per le opzioni dei gruppi a scelte e i conteggi;
//          vale l'opzione, se no il gruppo, se no il gruppo in cui sta (0 = non conta)
//   extra: { ricordo, foto, stella, evento, novita }  punti in più nel giorno
//   bonus: [{ tipo, nome, icona, molt, ... }]  moltiplicano i punti fatti quando la regola vale:
//     serie  { cosa, volte, giorni }   cosa fatta almeno `volte` volte negli ultimi `giorni` giorni
//     fila   { cosa, giorni }          cosa fatta `giorni` giorni di fila, fino a quel giorno
//     combo  { quante }                almeno `quante` cose con punti nello stesso giorno
//     voto   { cosa: 'Gruppo/voce', almeno }  un voto almeno `almeno` passi sopra il normale
//     stella {}                        giorno bello (★)
//   `cosa` è 'Gruppo' (qualsiasi cosa del gruppo o dei gruppi dentro) o 'Gruppo/opzione'.
//   I moltiplicatori attivi si sommano: ×1,5 e ×1,2 fanno ×1,7. Si moltiplicano solo i punti
//   fatti, che non sono mai negativi: un giorno storto non peggiora.
// Il livello viene dalla somma di tutti i punti fatti: dal livello n al n+1 ne servono 20 + 10 × (n − 1).
// I nomi delle cose stanno solo nei dati: nel codice ci sono solo i tipi di regola.
// ---------------------------------------------------------------------------

const PUNTI_ATTIVITA = [0, 1, 2, 3];
const MOLTIPLICATORI = [1.2, 1.5, 2, 3];
const GIORNI_NOVITA = 30;
const EXTRA = {
  ricordo: '📝 Un ricordo scritto',
  foto: '📷 Un ricordo con foto',
  stella: '⭐ Giorno bello (★)',
  evento: '🗓️ Un giorno con un evento',
  novita: `✨ Una cosa che non facevi da ${GIORNI_NOVITA} giorni (ognuna)`,
};
const TIPI_BONUS = {
  serie: { pulsante: '+ Serie', base: { nome: 'In forma', icona: '🔥', volte: 3, giorni: 7, molt: 1.5 } },
  fila: { pulsante: '+ Di fila', base: { nome: 'Di fila', icona: '⚡', giorni: 3, molt: 1.5 } },
  combo: { pulsante: '+ Combo', base: { nome: 'Combo', icona: '🎯', quante: 3, molt: 1.2 } },
  voto: { pulsante: '+ Voto alto', base: { nome: 'Carico', icona: '💪', almeno: 2, molt: 1.2 } },
  stella: { pulsante: '+ Giorno bello', base: { nome: 'Giorno bello', icona: '🌟', molt: 1.5 } },
};

const gioco = () => ({ punti: {}, extra: {}, bonus: [], ...((impostazioniGruppi && impostazioniGruppi.gioco) || {}) });
const giocoAttivo = () => { const g = gioco(); return [...Object.values(g.punti), ...Object.values(g.extra)].some((p) => p > 0); };
function cambiaGioco(modifica) {
  salvaImpostazioni({ gioco: modifica(gioco()) });
}

// I riassunti dei giorni servono molte volte (serie, novità, livelli): si tengono finché non si
// ridisegna una pagina, che svuota la memoria (le scelte potrebbero essere cambiate).
let riassuntiPronti = new Map();
function riassuntoSalvato(data) {
  if (!riassuntiPronti.has(data)) riassuntiPronti.set(data, riassuntoDelGiorno(data));
  return riassuntiPronti.get(data);
}

// Le cose fatte in un giorno, ognuna coi nomi con cui una regola può chiamarla.
function coseFatte(data) {
  const r = riassuntoSalvato(data);
  const chiavi = (g, o) => [o === undefined ? null : g.nome + '/' + o, g.nome, genitoreDi(g) && genitoreDi(g).nome].filter(Boolean);
  return [
    ...r.fatte.map(([g, o]) => ({ gruppo: g, opzione: o, nome: o, chiavi: chiavi(g, o) })),
    ...r.conteggi.filter(([, n]) => n > 0).map(([g]) => ({ gruppo: g, nome: g.nome, chiavi: chiavi(g) })),
  ];
}
const haFatto = (data, cosa) => coseFatte(data).some((c) => c.chiavi.includes(cosa));

function puntiDiCosa(gruppo, opzione) {
  const { punti } = gioco();
  const genitore = genitoreDi(gruppo);
  for (const chiave of [opzione !== undefined && gruppo.nome + '/' + opzione, gruppo.nome, genitore && genitore.nome]) {
    if (chiave && chiave in punti) return punti[chiave];
  }
  return 0;
}

function bonusAttivo(b, data, quanteConPunti) {
  const ultimi = (n) => giorniTra(indietro(data, n - 1), data);
  if (b.tipo === 'serie') return ultimi(b.giorni).filter((d) => haFatto(d, b.cosa)).length >= b.volte;
  if (b.tipo === 'fila') return ultimi(b.giorni).every((d) => haFatto(d, b.cosa));
  if (b.tipo === 'combo') return quanteConPunti >= b.quante;
  if (b.tipo === 'stella') return giornataBella(data);
  if (b.tipo === 'voto') {
    const taglio = (b.cosa || '').indexOf('/');
    const [gruppo, voce] = [b.cosa.slice(0, taglio), b.cosa.slice(taglio + 1)];
    const trovato = riassuntoSalvato(data).voti.find(([g]) => g.nome === gruppo);
    const coppia = trovato && trovato[1].find(([v]) => v === voce);
    return !!coppia && puntiDi(coppia[1], trovato[0]) >= b.almeno;
  }
  return false;
}

// Il punteggio di un giorno, con tutto quello che serve per spiegarlo:
//   { voti, righe: [[cosa, punti]], base, bonus: [regole attive], molt, fatto, totale }
// totale è undefined per un giorno senza niente (né voti, né cose fatte, né giornata).
function punteggioDi(data) {
  const voti = benessereDi(riassuntoSalvato(data));
  const g = gioco();
  const righe = [];
  const cose = coseFatte(data).map((c) => ({ ...c, punti: puntiDiCosa(c.gruppo, c.opzione) })).filter((c) => c.punti > 0);
  for (const c of cose) righe.push([conIcona(c.nome), c.punti]);
  const extra = (chiave, quante = 1) => { const p = (g.extra[chiave] || 0) * quante; if (p > 0) righe.push([EXTRA[chiave] + (quante > 1 ? ' × ' + quante : ''), p]); };
  const delGiorno = posts.filter((p) => p.data === data);
  if (delGiorno.length) extra('ricordo');
  if (delGiorno.some((p) => p.foto.length)) extra('foto');
  if (giornataBella(data)) extra('stella');
  if (eventiDel(data).length) extra('evento');
  if (g.extra.novita) {
    const prima = giorniTra(indietro(data, GIORNI_NOVITA), giornoPrima(data));
    const nuove = cose.filter((c) => !prima.some((d) => haFatto(d, c.chiavi[0]))).length;
    if (nuove) extra('novita', nuove);
  }
  const base = somma(righe.map(([, p]) => p));
  const bonus = base > 0 ? g.bonus.filter((b) => bonusAttivo(b, data, cose.length)) : [];
  const molt = 1 + somma(bonus.map((b) => b.molt - 1));
  const fatto = base * molt;
  const vuoto = voti === undefined && !fatto && !giornataPiena(giornataDel(data));
  return { voti, righe, base, bonus, molt, fatto, totale: vuoto ? undefined : (voti || 0) + fatto };
}

const scriviMolt = (m) => '×' + numeroLeggibile(arrotonda(m));
const badgeBonus = (bonus) => bonus.map((b) => `${b.icona || '⚡'} ${b.nome} ${scriviMolt(b.molt)}`).join(' · ');

// Il livello: { livello, punti (fatti nel livello), serve (per passare al prossimo), totale }
function livelloAttuale() {
  const date = [...giornate.map((g) => g.data), ...posts.map((p) => p.data)];
  let punti = date.length ? somma(giorniTra(date.reduce((a, b) => (a < b ? a : b)), oggi()).map((d) => punteggioDi(d).fatto)) : 0;
  const totale = punti;
  let livello = 1;
  let serve = 20;
  while (punti >= serve) { punti -= serve; livello++; serve = 20 + 10 * (livello - 1); }
  return { livello, punti, serve, totale };
}

function barraLivello() {
  const { livello, punti, serve } = livelloAttuale();
  return el('div', { className: 'livello' },
    el('span', { className: 'livello-nome', textContent: `🎮 Livello ${livello}` }),
    el('div', { className: 'livello-barra' }, el('span', { style: `width: ${Math.min(100, (punti / serve) * 100)}%` })),
    el('span', { className: 'livello-punti', textContent: `${numeroLeggibile(Math.floor(punti))}/${serve}` }));
}

// Il punteggio del giorno in Oggi: chiuso il numero e i bonus attivi, aperto da cosa viene.
function disegnaPunteggioOggi(data) {
  if (!giocoAttivo()) return '';
  const p = punteggioDi(data);
  return el('details', { className: 'punteggio-oggi' },
    el('summary', {},
      el('strong', { className: 'tinta', style: `--n: ${colorePunti(p.totale || 0)}`, textContent: scriviPunti(p.totale || 0) }),
      el('span', { textContent: ` come stai ${scriviPunti(p.voti || 0)} · fatto ${scriviPunti(p.fatto)}` }),
      p.bonus.length ? el('span', { className: 'punteggio-badge', textContent: p.bonus.map((b) => b.icona || '⚡').join('') }) : ''),
    ...p.righe.map(([cosa, punti]) => el('div', { className: 'punteggio-riga' }, el('span', { textContent: cosa }), el('span', { textContent: '+' + punti }))),
    ...p.bonus.map((b) => el('div', { className: 'punteggio-riga molt' }, el('span', { textContent: `${b.icona || '⚡'} ${b.nome}` }), el('span', { textContent: scriviMolt(b.molt) }))),
    p.righe.length ? '' : el('p', { className: 'nota', textContent: 'Ancora niente che vale punti: li scegli in Impostazioni → Gioco.' }));
}

// "+3", "−2", "0"; e il colore: dal rosso (−8 e sotto) al verde (+8 e sopra), 0 nel mezzo.
const scriviPunti = (p) => (p > 0 ? '+' : '') + numeroLeggibile(arrotonda(p)).replace('-', '−');
const colorePunti = (p) => Math.min(9, Math.max(1, 5 + p / 2));

// Dove sta ogni gruppo nella Home, scelto in Impostazioni (`impostazioniGruppi.home`, per nome):
// 'benessere' (conta nel benessere, solo per i gruppi di voti), 'riquadro' (solo nello scomparto
// della sua sezione) o 'nascosto'. Senza scelta i gruppi di voti stanno nel benessere, gli altri sono visibili.
const POSTI_HOME = { benessere: 'Nel benessere', riquadro: 'Visibile', nascosto: 'Nascosto' };
function postiPossibili(gruppo) {
  return gruppo.tipo === 'scala' ? ['benessere', 'riquadro', 'nascosto'] : ['riquadro', 'nascosto'];
}
function postoInHome(gruppo) {
  const scelto = ((impostazioniGruppi && impostazioniGruppi.home) || {})[gruppo.nome];
  if (postiPossibili(gruppo).includes(scelto)) return scelto;
  return gruppo.tipo === 'scala' ? 'benessere' : 'riquadro';
}
function cambiaPostoInHome(nome, posto) {
  salvaImpostazioni({ home: { ...((impostazioniGruppi && impostazioniGruppi.home) || {}), [nome]: posto } });
}

// I periodi della Home, tutti fino a ieri. L'anno comincia il primo gennaio.
const PERIODI = {
  settimana: { nome: '7 giorni', titolo: 'Ultimi 7 giorni', giorni: 7 },
  mese: { nome: 'Mese', titolo: 'Ultimi 30 giorni', giorni: 30 },
  anno: { nome: 'Anno', titolo: "Quest'anno" },
};
let periodoHome = 'settimana';

function indietro(data, giorni) {
  const d = new Date(data + 'T00:00');
  d.setDate(d.getDate() - giorni);
  return dataDa(d.getFullYear(), d.getMonth(), d.getDate());
}
function giorniDelPeriodo(periodo, fine) {
  const { giorni } = PERIODI[periodo];
  return giorniTra(giorni ? indietro(fine, giorni - 1) : fine.slice(0, 4) + '-01-01', fine);
}

// Tutto quello che serve alla Home per dei giorni: per gruppo, i numeri, i conteggi e
// le volte di ogni opzione; il benessere di ogni giorno; ricordi e giorni registrati.
function statistiche(giorni) {
  const riassunti = giorni.map(riassuntoSalvato);
  const s = { giorni, riassunti, numeri: new Map(), conteggi: new Map(), volte: new Map() };
  const aggiungi = (mappa, chiave, valori) => mappa.set(chiave, [...(mappa.get(chiave) || []), ...valori]);
  for (const r of riassunti) {
    for (const [voce, n] of r.numeri) aggiungi(s.numeri, voce, [n]);
    for (const [g, n] of r.conteggi) s.conteggi.set(g.nome, (s.conteggi.get(g.nome) || 0) + n);
    const scelte = [...r.fatte.map(([g, o]) => [g.nome, o]), ...r.umori.map((o) => [GRUPPO_UMORE, o])];
    for (const [g, o] of scelte) {
      if (!s.volte.has(g)) s.volte.set(g, new Map());
      s.volte.get(g).set(o, (s.volte.get(g).get(o) || 0) + 1);
    }
  }
  // Un valore per giorno: come sto più quello che ho fatto (vedi punteggioDi). Un giorno in cui si
  // è segnato qualcosa, ma nessun voto, vale quello che si è fatto; uno senza niente resta vuoto.
  s.punteggi = giorni.map(punteggioDi);
  s.benessere = s.punteggi.map((p) => p.totale);
  const delPeriodo = posts.filter((p) => p.data >= giorni[0] && p.data <= giorni[giorni.length - 1]);
  s.post = delPeriodo;
  s.registrati = giorni.filter((d) => giornataPiena(giornataDel(d)) || delPeriodo.some((p) => p.data === d)).length;
  s.belli = giorni.filter(giornataBella).length;
  return s;
}
const mediaSe = (valori) => (valori && valori.length ? media(valori) : undefined);

const benessereMedio = (s) => mediaSe(s.benessere.filter((v) => v !== undefined));

// "↑ 0,4" rispetto al periodo prima; niente se prima non c'era.
function freccia(adesso, prima) {
  if (adesso === undefined || prima === undefined) return '';
  const d = arrotonda(adesso - prima);
  return d > 0 ? '↑ ' + numeroLeggibile(d) : d < 0 ? '↓ ' + numeroLeggibile(-d) : '=';
}

// Un riquadro della Home: sopra l'icona e il nome, sotto il valore grande, e una nota piccola.
//   voto: se il valore è un voto da 1 a 9, prende il suo colore (dal rosso al verde)
function riquadro({ icona = '', nome, valore, nota = '', voto, onclick, largo = false, classe = '' }, ...altro) {
  return el(onclick ? 'button' : 'div', {
    className: 'riquadro' + (largo ? ' largo' : '') + (classe ? ' ' + classe : ''),
    ...(onclick ? { type: 'button', onclick } : {}),
  },
  el('span', { className: 'riquadro-nome', textContent: (icona ? icona + ' ' : '') + nome }),
  el('strong', {
    className: 'riquadro-valore' + (voto ? ' tinta' : ''),
    ...(voto ? { style: `--n: ${voto}` } : {}),
    textContent: valore,
  }),
  nota ? el('span', { className: 'riquadro-nota', textContent: nota }) : '',
  ...altro);
}
const scriviVoto = (n) => numeroLeggibile(arrotonda(n));

// Le colonne del benessere: colonne = [{ valore, etichetta }], in punti. Sopra la linea dello
// zero quelle positive, sotto quelle negative, alte in proporzione al più alto del periodo e
// del loro colore. Il numero sopra si scrive solo quando le colonne sono poche.
function graficoBenessere(colonne) {
  const conNumeri = colonne.length <= 12;
  const valori = colonne.map((c) => c.valore).filter((v) => v !== undefined);
  const alto = Math.max(0, ...valori);
  const basso = Math.max(0, ...valori.map((v) => -v));
  const totale = alto + basso || 1;
  const colonna = (v, massimo) => el('span', { className: 'grafico-colonna tinta', style: `--n: ${colorePunti(v)}; height: ${(Math.abs(v) / massimo) * 100}%` });
  return el('div', { className: 'grafico' + (conNumeri ? '' : ' fitto'), style: `--colonne: ${colonne.length}` },
    ...colonne.map(({ valore, etichetta }) => el('div', { className: 'grafico-giorno' },
      conNumeri ? el('span', { className: 'grafico-numero', textContent: valore !== undefined ? scriviPunti(valore) : '' }) : '',
      el('div', { className: 'grafico-spazio' },
        el('div', { className: 'grafico-su', style: `height: ${(alto / totale) * 100}%` }, valore > 0 ? colonna(valore, alto) : ''),
        el('div', { className: 'grafico-giu', style: `height: ${(basso / totale) * 100}%` }, valore < 0 ? colonna(valore, basso) : '')),
      el('span', { className: 'grafico-data', textContent: etichetta }))));
}

// Le colonne del periodo: una per giorno (nel mese l'etichetta ogni 7 giorni), una per mese nell'anno.
function colonneDelPeriodo(periodo, s) {
  if (periodo === 'anno') {
    const mesi = new Map();
    s.giorni.forEach((d, i) => { if (s.benessere[i] !== undefined) mesi.set(d.slice(5, 7), [...(mesi.get(d.slice(5, 7)) || []), s.benessere[i]]); });
    const ultimo = Number(s.giorni[s.giorni.length - 1].slice(5, 7));
    return Array.from({ length: ultimo }, (_, i) => {
      const mese = String(i + 1).padStart(2, '0');
      return { valore: mediaSe(mesi.get(mese)), etichetta: new Date(`${s.giorni[0].slice(0, 4)}-${mese}-01T00:00`).toLocaleDateString('it-IT', { month: 'narrow' }) };
    });
  }
  const fitto = s.giorni.length > 7;
  return s.giorni.map((d, i) => ({
    valore: s.benessere[i],
    etichetta: fitto
      ? ((s.giorni.length - 1 - i) % 7 === 0 ? String(Number(d.slice(8))) : '')
      : new Date(d + 'T00:00').toLocaleDateString('it-IT', { weekday: 'short' }),
  }));
}

// ---------------------------------------------------------------------------
// Gli scomparti della Home
//
// Uno per sezione di Oggi; toccandolo si apre. Quello che mostra da chiuso dipende dalla sezione:
//   Salute mentale: i punti dei suoi voti in percentuale del massimo, in media nel periodo
//   una sezione di soli voti: in quanti giorni la somma dei punti è sopra lo zero
//   le altre: i numeri (volte delle opzioni, totali dei conteggi); in Attività anche i ricordi
// ---------------------------------------------------------------------------

const SEZIONE_MENTE = 'Salute mentale';
const SEZIONE_ATTIVITA = 'Attività';
const scompartiAperti = new Set();

const nGiorni = (n) => (n === 1 ? '1 giorno' : n + ' giorni');
const somma = (numeri) => numeri.reduce((a, b) => a + b, 0);
const totaleVolte = (s, gruppo) => somma([...(s.volte.get(gruppo.nome) || new Map()).values()]);

// I voti di alcuni gruppi che valgono punti, ognuno col suo massimo e il giorno in cui è stato
// segnato la prima volta (prima non esisteva, quindi non conta).
function votiConPunti(gruppi) {
  return gruppi.filter((g) => g.tipo === 'scala' && normaleDi(g) !== undefined).flatMap((gruppo) => gruppo.opzioni
    .filter((voce) => !eNumero(gruppo, voce))
    .map((voce) => {
      const giorni = giornate.filter((g) => { const v = g.scelte[gruppo.nome]; return v && !Array.isArray(v) && voce in v; }).map((g) => g.data);
      return {
        gruppo,
        voce,
        massimo: puntiDi(gruppo.contrario ? minimoDi(gruppo) : massimoDi(gruppo), gruppo),
        peso: pesoDi(gruppo.nome, voce),
        dal: giorni.length ? giorni.reduce((a, b) => (a < b ? a : b)) : null,
      };
    })).filter((v) => v.dal);
}

// Il voto di ogni giorno compilato del periodo, da quando esiste; non segnato vale il normale.
function valoriDelVoto(s, { gruppo, voce, dal }) {
  return s.giorni.map((data, i) => {
    if (data < dal || !giornataPiena(giornataDel(data))) return undefined;
    const trovato = s.riassunti[i].voti.find(([g]) => g.nome === gruppo.nome);
    const coppia = trovato && trovato[1].find(([v]) => v === voce);
    return coppia ? coppia[1] : normaleDi(gruppo);
  });
}

// Per ogni giorno compilato { punti, massimo } dei voti, coi loro pesi. I giorni in cui esisteva
// meno di metà dei punti di adesso si saltano: con un voto solo il confronto non dice niente.
function puntiDeiGiorni(s, voti) {
  const pieno = somma(voti.map((v) => v.massimo * v.peso));
  const valori = voti.map((v) => valoriDelVoto(s, v));
  return s.giorni.map((_, i) => voti.reduce((t, v, k) => (valori[k][i] === undefined ? t : {
    punti: t.punti + puntiDi(valori[k][i], v.gruppo) * v.peso,
    massimo: t.massimo + v.massimo * v.peso,
  }), { punti: 0, massimo: 0 })).filter((g) => g.massimo > 0 && g.massimo * 2 >= pieno);
}
// undefined se nel periodo non c'è niente
const percentuale = (s, voti) => mediaSe(puntiDeiGiorni(s, voti).map((g) => (g.punti / g.massimo) * 100));
const scriviPercento = (n) => String(Math.round(n)).replace('-', '−') + '%';

// Una riga con nome, barra e valore; parte (da 0 a 1) è quanto è lunga la barra, senza non c'è.
function rigaScomparto(nome, valore, parte) {
  return el('div', { className: 'scomparto-riga' },
    el('span', { className: 'scomparto-riga-nome', textContent: nome }),
    el('span', { className: 'scomparto-riga-valore', textContent: valore }),
    parte === undefined ? '' : el('div', { className: 'scomparto-barra' }, el('span', { style: `width: ${Math.max(0, Math.min(1, parte)) * 100}%` })));
}

// I numeri che si vedono da chiuso: di un gruppo che contiene conteggi quelli,
// degli altri le volte. I voti si vedono solo da aperto.
// Gli eventi che toccano almeno un giorno del periodo
const eventiDelPeriodo = (s) => eventi.filter((e) => e.dal <= s.giorni[s.giorni.length - 1] && fineDi(e) >= s.giorni[0]);

function numeriDelGruppo(s, gruppo) {
  if (gruppo.nome === GRUPPO_EVENTI) return [[conIcona(gruppo.nome, nomeMostrato(gruppo)), eventiDelPeriodo(s).length]];
  const conteggi = [gruppo, ...figliDi(gruppo)].filter((g) => g.tipo === 'conteggio' && postoInHome(g) !== 'nascosto');
  if (conteggi.length) {
    const righe = conteggi.map((g) => [conIcona(g.nome), s.conteggi.get(g.nome) || 0]);
    const usati = righe.filter(([, n]) => n);
    return usati.length ? usati : conteggi.length === 1 ? righe : [[conIcona(gruppo.nome, nomeMostrato(gruppo)), 0]];
  }
  return gruppo.tipo || !gruppo.opzioni.length ? [] : [[conIcona(gruppo.nome, nomeMostrato(gruppo)), totaleVolte(s, gruppo)]];
}

// Da aperto: le sottocategorie di un gruppo.
function righeDelGruppo(s, gruppo, mente) {
  if (gruppo.nome === GRUPPO_EVENTI) {
    return eventiDelPeriodo(s).sort((a, b) => b.dal.localeCompare(a.dal))
      .map((e) => rigaScomparto('🗓️ ' + e.nome, scriviDateEvento(e)));
  }
  if (gruppo.tipo === 'conteggio') {
    const giorni = s.riassunti.filter((r) => r.conteggi.some(([g, n]) => g.nome === gruppo.nome && n)).length;
    const n = s.conteggi.get(gruppo.nome) || 0;
    return n ? [rigaScomparto(conIcona(gruppo.nome), `${numeroLeggibile(arrotonda(n))} in ${nGiorni(giorni)}`)] : [];
  }
  if (!gruppo.tipo) {
    const volte = [...(s.volte.get(gruppo.nome) || new Map())].sort((a, b) => b[1] - a[1]);
    return volte.map(([o, n]) => rigaScomparto(conIcona(o), String(n), n / volte[0][1]));
  }
  const righe = gruppo.opzioni.filter((v) => eNumero(gruppo, v) && s.numeri.has(v))
    .map((v) => rigaScomparto(conIcona(v), scriviVoto(media(s.numeri.get(v))) + ' in media'));
  for (const voto of votiConPunti([gruppo])) {
    const valori = valoriDelVoto(s, voto).filter((v) => v !== undefined);
    if (!valori.length) continue;
    const nome = conIcona(voto.voce);
    if (mente && voto.massimo > 0) {
      const p = media(valori.map((v) => puntiDi(v, gruppo))) / voto.massimo;
      righe.push(rigaScomparto(nome, scriviPercento(p * 100), p));
      continue;
    }
    if (mente) { // l'Ansia: può solo abbassare, quindi conta in quanti giorni c'è stata
      const giorni = valori.filter((v) => puntiDi(v, gruppo) < 0).length;
      righe.push(rigaScomparto(nome, giorni ? nGiorni(giorni) : 'mai'));
      continue;
    }
    // Gli altri voti: in quanti giorni c'è stato ogni gradino, dal più alto.
    const parole = paroleDi(gruppo, voto.voce);
    if (nomeSullaRiga(gruppo, voto.voce)) righe.push(el('p', { className: 'scomparto-voce', textContent: nome }));
    scalaDi(gruppo).map((n, i) => [n, i]).reverse().forEach(([n, i]) => {
      const giorni = valori.filter((v) => v === n).length;
      if (giorni) righe.push(rigaScomparto(parole[i] || mostraSuScala(n, gruppo), nGiorni(giorni), giorni / valori.length));
    });
  }
  return righe;
}

// I ricordi e l'archivio del periodo (nello scomparto Attività).
function righeDeiPost(s) {
  const ricordi = s.post.filter((p) => !p.raccolta);
  const foto = somma(s.post.map((p) => p.foto.length));
  const tag = new Map();
  for (const t of s.post.flatMap(tagArgomento)) tag.set(t, (tag.get(t) || 0) + 1);
  const primi = [...tag].sort((a, b) => b[1] - a[1]).slice(0, 3);
  return [
    rigaScomparto('📖 Ricordi', ricordi.length ? `${ricordi.length} in ${nGiorni(new Set(ricordi.map((p) => p.data)).size)}` : '0'),
    foto ? rigaScomparto('🖼️ Foto', String(foto)) : '',
    ...RACCOLTE.map((r) => [r.nome, s.post.filter((p) => p.raccolta === r.nome).length]).filter(([, n]) => n)
      .map(([nome, n]) => rigaScomparto(conIcona(nome), String(n))),
    s.belli ? rigaScomparto('⭐ Giorni belli', String(s.belli)) : '',
    ...primi.map(([t, n]) => rigaScomparto('🏷️ ' + t, String(n), n / primi[0][1])),
  ];
}

function disegnaScomparto(s, prima, nome, gruppi, posizione) {
  const aperto = scompartiAperti.has(nome);
  const principali = gruppi.filter((g) => !genitoreDi(g));
  const mente = nome === SEZIONE_MENTE;
  const voti = votiConPunti(gruppi);
  let faccia;
  if (mente) {
    const [ora, allora] = [percentuale(s, voti), percentuale(prima, voti)];
    faccia = [
      el('strong', { className: 'riquadro-valore', textContent: ora === undefined ? '–' : scriviPercento(ora) }),
      el('span', { className: 'riquadro-nota', textContent: 'del massimo' + (allora === undefined ? '' : `, prima ${scriviPercento(allora)}`) })];
  } else if (gruppi.every((g) => g.tipo === 'scala')) {
    const [ora, allora] = [s, prima].map((x) => puntiDeiGiorni(x, voti));
    const bene = (giorni) => giorni.filter((g) => g.punti > 0).length;
    faccia = [
      el('strong', { className: 'riquadro-valore', textContent: ora.length ? `${bene(ora)} su ${ora.length}` : '–' }),
      el('span', { className: 'riquadro-nota', textContent: 'giorni bene' + (allora.length ? `, prima ${bene(allora)} su ${allora.length}` : '') })];
  } else {
    const numeri = principali.flatMap((g) => numeriDelGruppo(s, g));
    if (nome === SEZIONE_ATTIVITA) numeri.push(['📖 Ricordi', s.post.filter((p) => !p.raccolta).length]);
    faccia = numeri.map(([n, v]) => rigaScomparto(n, numeroLeggibile(arrotonda(v))));
  }
  // Ogni gruppo principale con le sue righe e quelle dei gruppi che ha dentro.
  const blocchi = aperto ? principali.map((g) => [
    conIcona(g.nome, nomeMostrato(g)),
    [g, ...figliDi(g).filter((f) => gruppi.includes(f))].flatMap((x) => righeDelGruppo(s, x, mente)),
  ]) : [];
  if (aperto && nome === SEZIONE_ATTIVITA) blocchi.push(['📝 Diario', righeDeiPost(s)]);
  return el('section', { className: `riquadro scomparto colore-${posizione % COLORI_GRUPPI}${aperto ? ' aperto' : ''}` },
    el('button', { type: 'button', className: 'scomparto-testa', ariaExpanded: String(aperto), onclick: () => { scompartiAperti[aperto ? 'delete' : 'add'](nome); disegnaHome(); } },
      el('span', { className: 'scomparto-titolo' }, el('span', { textContent: conIcona(nome) }), el('span', { className: classeFreccetta(aperto) })),
      ...faccia),
    ...blocchi.filter(([, righe]) => righe.length).map(([titolo, righe]) => el('div', { className: 'scomparto-blocco' }, el('h4', { textContent: titolo }), ...righe)));
}

function disegnaScomparti(s, prima) {
  return [...sezioniAttuali(), SEZIONE_ALTRO]
    .map((nome) => [nome, gruppiInOrdine().filter((g) => sezioneDi(g) === nome && postoInHome(g) !== 'nascosto')])
    .filter(([, gruppi]) => gruppi.length)
    .map(([nome, gruppi], i) => disegnaScomparto(s, prima, nome, gruppi, i));
}

function disegnaHome() {
  riassuntiPronti = new Map();
  const adesso = oggi();
  const ieri = giornoPrima(adesso);
  const periodo = periodoHome;
  const giorni = giorniDelPeriodo(periodo, ieri);
  const s = statistiche(giorni);
  const prima = statistiche(giorniTra(indietro(giorni[0], giorni.length), giornoPrima(giorni[0])));
  const settimana = periodo === 'settimana';

  // Il riquadro del benessere: nella settimana il numero di ieri, negli altri periodi la media.
  const numero = settimana ? s.benessere[s.benessere.length - 1] : benessereMedio(s);
  const conGioco = giocoAttivo();
  const ultimo = s.punteggi[s.punteggi.length - 1];
  const spiegaIeri = conGioco && numero !== undefined
    ? ` · come stai ${scriviPunti(ultimo.voti || 0)}, fatto ${scriviPunti(ultimo.fatto)}${ultimo.bonus.length ? ' · ' + badgeBonus(ultimo.bonus) : ''}` : '';
  const benessere = riquadro({
    icona: conGioco ? '🎮' : '✨',
    nome: conGioco ? 'Punteggio di vita' : 'Benessere',
    valore: numero === undefined ? '–' : scriviPunti(numero),
    voto: numero === undefined ? undefined : colorePunti(numero),
    nota: settimana ? 'ieri' + spiegaIeri : `in media · ${freccia(numero, benessereMedio(prima)) || 'prima non c\'erano voti'}`,
    largo: true,
    classe: 'riquadro-benessere', // in style.css ha il gradiente
    onclick: settimana ? () => apriGiorno(ieri) : undefined,
  }, graficoBenessere(colonneDelPeriodo(periodo, s)), conGioco ? barraLivello() : '');

  const lungo = (data, opzioni) => new Date(data + 'T00:00').toLocaleDateString('it-IT', opzioni);
  $('pagina-home').replaceChildren(
    el('div', { className: 'home-testa' },
      el('h2', { textContent: 'La mia vita' }),
      el('p', { className: 'home-data', textContent: lungo(adesso, { weekday: 'long', day: 'numeric', month: 'long' }) })),
    el('div', { className: 'home-periodi' }, ...Object.entries(PERIODI).map(([nome, p]) => el('button', {
      type: 'button',
      className: 'chip' + (nome === periodo ? ' attivo' : ''),
      textContent: p.nome,
      onclick: () => { periodoHome = nome; disegnaHome(); },
    }))),
    el('h3', { className: 'home-titolo', textContent: `${PERIODI[periodo].titolo}, fino a ieri` }),
    el('div', { className: 'riquadri' }, benessere, ...disegnaScomparti(s, prima)),
    el('p', { className: 'home-piede', textContent: `Giorni registrati: ${s.registrati} su ${giorni.length}` }),
  );
}

// ---------------------------------------------------------------------------
// Impostazioni
//
// Una pagina con le scelte che valgono per tutto il diario. Per ora una sola: quanto pesa
// ogni voto da 1 a 9 nel benessere. Si salvano nelle impostazioni, quindi arrivano anche
// agli altri dispositivi.
// ---------------------------------------------------------------------------

function cambiaPeso(gruppo, voce, peso) {
  const pesi = { ...((impostazioniGruppi && impostazioniGruppi.pesi) || {}) };
  if (peso === PESO_NORMALE) delete pesi[chiavePeso(gruppo, voce)];
  else pesi[chiavePeso(gruppo, voce)] = peso;
  salvaImpostazioni({ pesi });
}

// ---------------------------------------------------------------------------
// PIN
//
// Un codice di 4 cifre chiesto all'apertura del diario. È una serratura, non una cassaforte:
// i ricordi nel browser e sul Drive non sono cifrati. Il PIN non è mai salvato com'è: nelle
// impostazioni (che viaggiano col Drive, così vale su tutti i dispositivi) c'è solo la sua
// impronta, cioè SHA-256 di sale + PIN. Se lo si dimentica, dalla console del browser:
// salvaImpostazioni({ pin: null }) e poi si ricarica la pagina.
// ---------------------------------------------------------------------------

const CIFRE_PIN = 4;
let pinScritto = '';

// Il PIN si chiede quando il diario si apre davvero, non quando la pagina si ricarica poco dopo
// essere stata usata: il rinnovo di Drive, o il gesto "indietro" che finisce su una pagina di
// Google rimasta nella cronologia (non si può togliere: il browser decide cosa tiene). Per questo
// sessionStorage, che resta finché resta aperta la scheda o l'app, ricorda l'ultimo momento in cui
// il diario era sbloccato; entro MINUTI_SENZA_PIN la pagina che si ricarica non lo chiede.
// Chiudendo l'app (o dopo una pausa più lunga, se iOS la ricarica) il PIN torna.
const CHIAVE_SBLOCCO = 'diario.sbloccato';
const MINUTI_SENZA_PIN = 10;
let sbloccato = false; // diventa vero dopo il PIN giusto, o all'apertura se il PIN non serve
function ricordaSblocco() {
  if (!sbloccato) return;
  try { sessionStorage.setItem(CHIAVE_SBLOCCO, String(Date.now())); } catch { /* il PIN si chiederà */ }
}
function sbloccatoDaPoco() {
  try { return Date.now() - Number(sessionStorage.getItem(CHIAVE_SBLOCCO) || 0) < MINUTI_SENZA_PIN * 60000; } catch { return false; }
}
window.addEventListener('pagehide', ricordaSblocco);

async function improntaDi(sale, pin) {
  const byte = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sale + ':' + pin));
  return [...new Uint8Array(byte)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// crypto.subtle esiste solo su HTTPS e su localhost: altrove (192.168…) niente PIN.
const pinAttivo = () => !!(impostazioniGruppi && impostazioniGruppi.pin && window.crypto && crypto.subtle);

async function scegliPin() {
  const primo = prompt(`Nuovo PIN (${CIFRE_PIN} cifre)`);
  if (primo === null) return;
  if (!new RegExp(`^\\d{${CIFRE_PIN}}$`).test(primo.trim())) {
    alert(`Il PIN deve essere di ${CIFRE_PIN} cifre.`);
    return;
  }
  if (prompt('Scrivilo di nuovo') !== primo) {
    alert('I due PIN non sono uguali: non è cambiato niente.');
    return;
  }
  const sale = nuovoId();
  salvaImpostazioni({ pin: { sale, impronta: await improntaDi(sale, primo.trim()) } });
}

function togliPin() {
  if (confirm('Togliere il PIN? Il diario si aprirà senza chiederlo, su tutti i dispositivi.')) salvaImpostazioni({ pin: null });
}

// La schermata col tastierino, sopra a tutto, finché non si scrive il PIN giusto.
function mostraBlocco() {
  pinScritto = '';
  const pallini = el('div', { className: 'blocco-pallini' });
  const disegnaPallini = () => pallini.replaceChildren(...Array.from({ length: CIFRE_PIN }, (_, i) => el('span', { className: i < pinScritto.length ? 'pieno' : '' })));
  const premi = async (tasto) => {
    if (tasto === '⌫') pinScritto = pinScritto.slice(0, -1);
    else if (pinScritto.length < CIFRE_PIN) pinScritto += tasto;
    disegnaPallini();
    if (pinScritto.length < CIFRE_PIN) return;
    const { sale, impronta } = impostazioniGruppi.pin;
    if (await improntaDi(sale, pinScritto) === impronta) {
      $('blocco').hidden = true;
      sbloccato = true;
      ricordaSblocco();
      document.removeEventListener('keydown', tastiera);
      riprendiBozza();
      return;
    }
    pallini.classList.add('sbagliato');
    setTimeout(() => { pallini.classList.remove('sbagliato'); pinScritto = ''; disegnaPallini(); }, 500);
  };
  // Dal Mac si può scrivere anche con la tastiera.
  const tastiera = (e) => {
    if (/^\d$/.test(e.key)) premi(e.key);
    else if (e.key === 'Backspace') premi('⌫');
  };
  document.addEventListener('keydown', tastiera);
  disegnaPallini();
  $('blocco').replaceChildren(
    el('h2', { textContent: 'Diario' }),
    pallini,
    el('div', { className: 'blocco-tasti' },
      ...['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'].map((t) => (t
        ? el('button', { type: 'button', textContent: t, ariaLabel: t === '⌫' ? 'Cancella' : t, onclick: () => premi(t) })
        : el('span')))));
  $('blocco').hidden = false;
}

// La sezione Gioco delle Impostazioni: punti, extra, moltiplicatori. I gruppi aperti restano
// aperti quando la pagina si ridisegna dopo un tocco.
const giocoAperti = new Set();

function sceltaTendina(opzioni, valore, cambia) {
  const tendina = el('select', { onchange: (e) => cambia(e.target.value) },
    ...opzioni.map(([v, scritta]) => el('option', { value: String(v), textContent: scritta })));
  tendina.value = String(valore);
  return tendina;
}
const numeriDa = (da, a, scritta = (n) => String(n)) => Array.from({ length: a - da + 1 }, (_, i) => [da + i, scritta(da + i)]);

// Le cose che una regola può guardare: ogni gruppo a scelte o conteggio, e le sue opzioni.
function coseDaScegliere() {
  return gruppiInOrdine().filter((g) => g.tipo !== 'scala' && g.nome !== GRUPPO_UMORE).flatMap((g) => [
    [g.nome, (genitoreDi(g) ? '  ' : '') + (g.tipo ? conIcona(g.nome) : `${conIcona(g.nome)} (qualsiasi)`)],
    ...(g.tipo || g.ricerca ? [] : g.opzioni.filter((o) => !stessoNome(o, NIENTE)).map((o) => [g.nome + '/' + o, '    ' + conIcona(o)])),
  ]);
}
const votiDaScegliere = () => gruppiAttuali().filter((g) => g.tipo === 'scala' && normaleDi(g) !== undefined)
  .flatMap((g) => g.opzioni.filter((v) => !eNumero(g, v)).map((v) => [g.nome + '/' + v, conIcona(v)]));

function chipPunti(attivo, cambia, etichetta) {
  return el('div', { className: 'peso-scelte' }, ...PUNTI_ATTIVITA.map((n) => el('button', {
    type: 'button',
    className: 'chip' + (attivo === n ? ' attivo' : ''),
    textContent: n ? '+' + n : '0',
    ariaLabel: `${etichetta}: ${n}`,
    onclick: () => cambia(n),
  })));
}

function cambiaPunti(chiave, n, ereditato) {
  cambiaGioco((g) => {
    const punti = { ...g.punti };
    if (n === ereditato) delete punti[chiave];
    else punti[chiave] = n;
    return { ...g, punti };
  });
}

function cambiaBonus(i, cambi) {
  cambiaGioco((g) => ({ ...g, bonus: g.bonus.map((b, k) => (k === i ? { ...b, ...cambi } : b)) }));
}

function disegnaBonus(b, i) {
  const cose = coseDaScegliere();
  const tendinaCosa = (elenco) => sceltaTendina(elenco, b.cosa, (cosa) => cambiaBonus(i, { cosa }));
  const numero = (campo, da, a, scritta) => sceltaTendina(numeriDa(da, a, scritta), b[campo], (v) => cambiaBonus(i, { [campo]: Number(v) }));
  const regola = {
    serie: () => [tendinaCosa(cose), ' almeno ', numero('volte', 1, 14), ' volte negli ultimi ', numero('giorni', 2, 30), ' giorni'],
    fila: () => [tendinaCosa(cose), ' per ', numero('giorni', 2, 30), ' giorni di fila'],
    combo: () => ['almeno ', numero('quante', 2, 8), ' cose con punti nello stesso giorno'],
    voto: () => [tendinaCosa(votiDaScegliere()), ' almeno ', numero('almeno', 1, 6, (n) => '+' + n), ' sopra il normale'],
    stella: () => ['quando il giorno ha la stella ★'],
  }[b.tipo];
  return el('div', { className: 'bonus' },
    el('div', { className: 'bonus-testa' },
      el('button', {
        type: 'button',
        className: 'btn-testo bonus-icona',
        textContent: b.icona || '⚡',
        ariaLabel: 'Cambia icona',
        onclick: () => { const icona = prompt('Icona (un\'emoji)', b.icona || ''); if (icona !== null) cambiaBonus(i, { icona: icona.trim() }); },
      }),
      el('input', { type: 'text', className: 'campo-impostazione', value: b.nome, onchange: (e) => cambiaBonus(i, { nome: e.target.value.trim() || TIPI_BONUS[b.tipo].base.nome }) }),
      el('button', {
        type: 'button',
        className: 'btn-testo',
        textContent: '×',
        ariaLabel: 'Togli',
        onclick: () => { if (confirm(`Togliere "${b.nome}"?`)) cambiaGioco((g) => ({ ...g, bonus: g.bonus.filter((_, k) => k !== i) })); },
      })),
    el('div', { className: 'bonus-regola' }, ...(regola ? regola() : [])),
    el('div', { className: 'peso-scelte' }, ...MOLTIPLICATORI.map((m) => el('button', {
      type: 'button',
      className: 'chip' + (b.molt === m ? ' attivo' : ''),
      textContent: scriviMolt(m),
      onclick: () => cambiaBonus(i, { molt: m }),
    }))));
}

function nuovoBonus(tipo) {
  const prima = tipo === 'voto' ? votiDaScegliere()[0] : coseDaScegliere()[0];
  cambiaGioco((g) => ({ ...g, bonus: [...g.bonus, { tipo, ...TIPI_BONUS[tipo].base, ...(prima ? { cosa: prima[0] } : {}) }] }));
}

function disegnaGiocoImpostazioni() {
  const g = gioco();
  const ieri = punteggioDi(giornoPrima(oggi()));
  const gruppi = gruppiInOrdine().filter((x) => x.tipo !== 'scala' && x.nome !== GRUPPO_UMORE);
  const blocchi = gruppi.map((gruppo) => {
    const genitore = genitoreDi(gruppo);
    const delGenitore = genitore && genitore.nome in g.punti ? g.punti[genitore.nome] : 0;
    const delGruppo = puntiDiCosa(gruppo);
    const opzioni = gruppo.tipo || gruppo.ricerca ? [] : gruppo.opzioni.filter((o) => !stessoNome(o, NIENTE));
    const dettagli = el('details', { className: 'pesi-gruppo gioco-gruppo' + (genitore ? ' rientrato' : ''), open: giocoAperti.has(gruppo.nome) },
      el('summary', {},
        el('span', { className: 'voce-nome', textContent: conIcona(gruppo.nome, nomeMostrato(gruppo)) }),
        el('span', { className: 'gioco-valore', textContent: delGruppo ? '+' + delGruppo : opzioni.some((o) => puntiDiCosa(gruppo, o)) ? 'a scelta' : '0' })),
      el('div', { className: 'peso' },
        el('span', { className: 'voce-nome', textContent: gruppo.tipo ? 'Ogni giorno con almeno 1' : opzioni.length ? 'Ogni cosa del gruppo' : 'Ognuna' }),
        chipPunti(delGruppo, (n) => cambiaPunti(gruppo.nome, n, delGenitore), gruppo.nome)),
      ...opzioni.map((o) => el('div', { className: 'peso rientrato' },
        el('span', { className: 'voce-nome', textContent: conIcona(o) }),
        chipPunti(puntiDiCosa(gruppo, o), (n) => cambiaPunti(gruppo.nome + '/' + o, n, delGruppo), o))));
    dettagli.addEventListener('toggle', () => giocoAperti[dettagli.open ? 'add' : 'delete'](gruppo.nome));
    return dettagli;
  });
  return el('section', { className: 'impostazione' },
    el('h3', { textContent: '🎮 Gioco' }),
    el('p', { className: 'nota', textContent: 'Il punteggio di vita di un giorno è come stai (i voti, qui sopra) più quello che hai fatto. Scegli quanto vale ogni cosa (mai meno di zero), i punti extra e i moltiplicatori: quando la loro regola vale, moltiplicano i punti fatti in quel giorno, e più moltiplicatori insieme si sommano (×1,5 e ×1,2 fanno ×1,7). Tutti i punti fatti si accumulano nei livelli.' }),
    el('p', { className: 'impostazione-anteprima' }, 'Ieri: come stai ', el('strong', { textContent: scriviPunti(ieri.voti || 0) }),
      ', fatto ', el('strong', { textContent: scriviPunti(ieri.fatto) }),
      ieri.bonus.length ? ` (${badgeBonus(ieri.bonus)})` : ''),
    giocoAttivo() ? barraLivello() : '',
    el('h4', { className: 'gioco-titolo', textContent: 'Punti per quello che fai' }),
    ...blocchi,
    el('h4', { className: 'gioco-titolo', textContent: 'Punti extra' }),
    ...Object.entries(EXTRA).map(([chiave, scritta]) => el('div', { className: 'peso' },
      el('span', { className: 'voce-nome', textContent: scritta }),
      chipPunti(g.extra[chiave] || 0, (n) => cambiaGioco((x) => ({ ...x, extra: { ...x.extra, [chiave]: n } })), scritta))),
    el('h4', { className: 'gioco-titolo', textContent: 'Moltiplicatori' }),
    g.bonus.length ? '' : el('p', { className: 'nota', textContent: 'Nessuno per ora. Per esempio "In forma": sport almeno 3 volte in 7 giorni, ×1,5.' }),
    ...g.bonus.map(disegnaBonus),
    el('div', { className: 'chips' }, ...Object.entries(TIPI_BONUS).map(([tipo, { pulsante }]) => el('button', {
      type: 'button',
      className: 'btn-secondario',
      textContent: pulsante,
      onclick: () => nuovoBonus(tipo),
    }))));
}

function disegnaImpostazioni() {
  riassuntiPronti = new Map();
  const ieri = giornoPrima(oggi());
  const benessereIeri = benessereDi(riassuntoDelGiorno(ieri));
  // I pesi per gruppo principale: le sue voci e quelle dei gruppi che ha dentro, se stanno nel benessere.
  const rigaPeso = (g, voce) => el('div', { className: 'peso' },
    el('span', { className: 'voce-nome', textContent: conIcona(voce) }),
    el('div', { className: 'peso-scelte' }, ...PESI.map((n) => el('button', {
      type: 'button',
      className: 'chip' + (pesoDi(g.nome, voce) === n ? ' attivo' : ''),
      textContent: String(n),
      ariaLabel: `Peso di ${voce}: ${n}`,
      onclick: () => cambiaPeso(g.nome, voce, n),
    }))));
  const righePeso = (g) => (g.tipo === 'scala' && postoInHome(g) === 'benessere'
    ? g.opzioni.filter((v) => !eNumero(g, v)).map((voce) => rigaPeso(g, voce)) : []);
  const blocchiPesi = gruppiAttuali().filter((g) => !genitoreDi(g))
    .map((g) => [g, [...righePeso(g), ...figliDi(g).flatMap(righePeso)]])
    .filter(([, righe]) => righe.length);
  $('pagina-impostazioni').replaceChildren(
    el('h2', { className: 'impostazioni-titolo', textContent: 'Impostazioni' }),
    el('section', { className: 'impostazione' },
      el('h3', { textContent: '🔒 PIN' }),
      el('p', { className: 'nota', textContent: pinAttivo()
        ? `Il diario chiede il PIN quando si apre, su tutti i dispositivi.`
        : `Senza PIN il diario si apre subito. Con il PIN chiede ${CIFRE_PIN} cifre all'apertura, su tutti i dispositivi.` }),
      el('div', { className: 'chips' },
        el('button', { type: 'button', className: 'btn-secondario', textContent: pinAttivo() ? 'Cambia PIN' : 'Scegli un PIN', onclick: () => scegliPin().catch(mostraErrore) }),
        pinAttivo() ? el('button', { type: 'button', className: 'btn-secondario', textContent: 'Togli PIN', onclick: togliPin }) : '')),
    el('section', { className: 'impostazione' },
      el('h3', { textContent: '📍 Luogo di solito' }),
      el('p', { className: 'nota', textContent: 'Un ricordo nuovo parte da questo luogo; lo cambi quando sei altrove.' }),
      el('input', {
        type: 'text',
        className: 'campo-impostazione',
        value: luogoDiSolito(),
        placeholder: 'Per esempio la tua città',
        autocapitalize: 'sentences',
        onchange: (e) => salvaImpostazioni({ luogo: maiuscolaIniziale(e.target.value.trim().replace(/\s+/g, ' ')) }),
      })),
    el('section', { className: 'impostazione' },
      el('h3', { textContent: '🏠 Home' }),
      el('p', { className: 'nota', textContent: 'Ogni gruppo compare nello scomparto della sua sezione, a meno che sia nascosto. I gruppi di voti nel benessere contano anche nel suo calcolo.' }),
      ...gruppiInOrdine().map((g) => el('div', { className: 'peso' + (genitoreDi(g) ? ' rientrato' : '') },
        el('span', { className: 'voce-nome', textContent: conIcona(g.nome, nomeMostrato(g)) }),
        el('div', { className: 'peso-scelte' }, ...postiPossibili(g).map((posto) => el('button', {
          type: 'button',
          className: 'chip' + (postoInHome(g) === posto ? ' attivo' : ''),
          textContent: POSTI_HOME[posto],
          onclick: () => cambiaPostoInHome(g.nome, posto),
        })))))),
    el('section', { className: 'impostazione' },
      el('h3', { textContent: '✨ Calcolo del benessere' }),
      el('p', { className: 'nota', textContent: 'Il benessere di un giorno è la somma dei punti: ogni voto vale quanti passi è lontano dal suo normale (Felicità 7 = +2, Ansia 2 = −2), e quello che non segni vale 0. Qui scegli quanto conta ognuno: 0 non conta, 1 normale, 2 il doppio, 3 il triplo.' }),
      el('p', { className: 'impostazione-anteprima' }, 'Ieri, con questi pesi: ',
        benessereIeri === undefined
          ? 'nessun voto'
          : el('strong', { className: 'tinta', style: `--n: ${colorePunti(benessereIeri)}; color: var(--tinta)`, textContent: scriviPunti(benessereIeri) })),
      ...blocchiPesi.map(([g, righe]) => el('div', { className: 'pesi-gruppo' },
        el('h4', { textContent: conIcona(g.nome, nomeMostrato(g)) }), ...righe))),
    disegnaGiocoImpostazioni(),
    el('section', { className: 'impostazione' },
      el('h3', { textContent: '📷 Foto' }),
      el('p', { className: 'nota', textContent: `Le foto nuove si salvano a ${FOTO_LATO_MAX} px sul lato lungo (sul Drive va una copia a ${FOTO_GRANDE_LATO} px). Quelle salvate prima del 13 dicembre 2026 erano più grandi: qui si riducono anche loro, e il backup pesa circa la metà. Vale per questo dispositivo; sul Drive restano le copie grandi.` }),
      el('button', {
        type: 'button',
        className: 'btn-secondario',
        textContent: 'Riduci le foto',
        onclick: (e) => { const b = e.currentTarget; b.disabled = true; riduciFoto(b).catch(mostraErrore).finally(() => { b.disabled = false; b.textContent = 'Riduci le foto'; }); },
      })),
  );
}

// ---------------------------------------------------------------------------
// Pagine e menu
//
// Ogni pagina ha il suo elemento e la sua funzione di disegno. Si ridisegna solo quella
// mostrata, perché la timeline ha le foto. Le pagine principali stanno sia nella barra in
// basso sia nel menu laterale (☰); impostazioni solo nel menu. Il calendario è una scheda del Diario.
// ---------------------------------------------------------------------------

const PAGINE = {
  home: { elemento: 'pagina-home', disegna: disegnaHome, nome: 'Home', icona: '🏠' },
  oggi: { elemento: 'pagina-oggi', disegna: disegnaOggi, nome: 'Oggi', icona: '☀️' },
  diario: { elemento: 'timeline', disegna: disegnaTimeline, nome: 'Diario', icona: '📖' },
  archivio: { elemento: 'pagina-archivio', disegna: disegnaArchivio, nome: 'Archivio', icona: '🗂️' },
  statistiche: { elemento: 'pagina-statistiche', disegna: disegnaStatistiche, nome: 'Statistiche', icona: '📊' },
  impostazioni: { elemento: 'pagina-impostazioni', disegna: disegnaImpostazioni, nome: 'Impostazioni', icona: '⚙️' },
};
const PAGINE_PRINCIPALI = ['home', 'oggi', 'diario', 'archivio', 'statistiche'];
let paginaAttuale = 'home';
const pulsantiPagine = []; // [nome della pagina, pulsante], sia della barra sia del menu

function disegnaPagina() {
  PAGINE[paginaAttuale].disegna();
}

function mostraPagina(pagina) {
  paginaAttuale = pagina;
  for (const [nome, { elemento }] of Object.entries(PAGINE)) $(elemento).hidden = nome !== pagina;
  for (const [nome, pulsante] of pulsantiPagine) pulsante.classList.toggle('attiva', nome === pagina);
  $('filtri').hidden = pagina !== 'diario' || vistaDiario !== 'griglia';
  $('btn-nuovo').hidden = pagina !== 'diario';
  disegnaPagina();
  window.scrollTo(0, 0);
  calendarioInFondo();
}

// Quello che succede toccando una pagina nella barra o nel menu.
function vaiA(pagina) {
  if (pagina === 'oggi') giornoMostrato = null;
  // Toccare Archivio mentre si è dentro una raccolta riporta all'elenco delle raccolte.
  if (pagina === 'archivio' && paginaAttuale === 'archivio') raccoltaAperta = null;
  if ($('dlg-menu').open) $('dlg-menu').close();
  mostraPagina(pagina);
}

function disegnaMenu() {
  const pulsante = (nome, className) => {
    const { nome: scritta, icona } = PAGINE[nome];
    const b = el('button', { type: 'button', className, onclick: () => vaiA(nome) },
      el('span', { className: 'pagina-icona', textContent: icona }), el('span', { textContent: scritta }));
    pulsantiPagine.push([nome, b]);
    return b;
  };
  $('barra-pagine').replaceChildren(...PAGINE_PRINCIPALI.map((n) => pulsante(n, '')));
  $('menu-voci').replaceChildren(
    ...PAGINE_PRINCIPALI.map((n) => pulsante(n, 'menu-voce')),
    el('hr'),
    ...Object.keys(PAGINE).filter((n) => !PAGINE_PRINCIPALI.includes(n)).map((n) => pulsante(n, 'menu-voce')));
}

function apriGiorno(data) {
  giornoMostrato = data === oggi() ? null : data;
  mostraPagina('oggi');
}

// ---------------------------------------------------------------------------
// Statistiche
//
// Si ricalcolano dai post ogni volta che si apre la pagina: quanti ricordi ci
// sono, i tag (i più usati; per il tag scelto, mese per mese e con quali altri
// tag compare), le parole e i nomi più citati nei testi. I grafici sono fatti
// di semplici elementi HTML.
// ---------------------------------------------------------------------------

const TAG_IN_CLASSIFICA = 15;
const PAROLE_IN_CLASSIFICA = 15;
const MESI_NEL_GRAFICO = 12;

// Parole troppo comuni per dire qualcosa: non entrano nella classifica.
// Quelle di una o due lettere sono già escluse.
const PAROLE_VUOTE = new Set(`
  il lo la le gli una uno un del dello della dei degli delle dell nel nello nella nei negli nelle nell
  al allo alla ai agli alle all dal dallo dalla dai dagli dalle dall sul sullo sulla sui sugli sulle sull
  col coi con per tra fra che chi cui non come dove quando perché perche mentre anche ancora
  già gia poi dopo prima ora adesso sempre mai più piu meno molto molta molti molte tanto tanta tanti
  tante poco troppo tutto tutta tutti tutte altro altra altri altre stesso stessa questo questa questi
  queste quello quella quelli quelle quel ogni qualche nessuno niente cosa cose così cosi bene male
  solo sola però pero quindi oppure infatti invece insieme verso senza sotto sopra dentro fuori
  mio mia miei mie tuo tua tuoi tue suo sua suoi sue nostro nostra nostri nostre loro lui lei noi voi
  essi esse sono sei siamo siete era ero eri erano eravamo stato stata stati state essere sarà sara
  sarebbe fosse hai abbiamo avete hanno avuto avere avevo aveva avevamo avevano fatto fatta fatti
  fare faccio fa fanno facciamo andato andata andati andate andare vado andiamo stato sto stavo
  stavamo stare può puo posso possiamo devo deve dobbiamo voglio vuole volevo detto dire dice
  oggi ieri domani giorno giornata sera stasera mattina notte volta volte anno anni mese
  ecco qui qua lì li là sia nemmeno neanche proprio davvero
`.split(/\s+/).filter(Boolean));

let tagScelto = null; // il tag mostrato in dettaglio; si sceglie toccandolo

function scegliTag(tag) {
  tagScelto = tag;
  disegnaStatistiche();
}

// voci: [[nome, numero], ...] dal più grande. Con quandoTocchi le righe sono pulsanti.
function disegnaClassifica(voci, scelto = null, quandoTocchi = null) {
  const massimo = voci.length ? voci[0][1] : 1;
  return el('div', { className: 'stat-classifica' }, ...voci.map(([nome, numero]) => el(quandoTocchi ? 'button' : 'div', {
    type: 'button',
    className: 'stat-riga' + (nome === scelto ? ' scelta' : ''),
    onclick: quandoTocchi && (() => quandoTocchi(nome)),
  },
  el('span', { className: 'stat-riga-nome', textContent: nome }),
  el('span', { className: 'stat-riga-barra', style: `width: ${(numero / massimo) * 100}%` }),
  el('span', { className: 'stat-riga-numero', textContent: numero }))));
}

// Le N voci più grandi di una Map(nome -> numero)
function primi(conteggio, n) {
  return [...conteggio].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'it')).slice(0, n);
}

// Conta le parole dei testi. Le parole scritte in minuscolo vanno in `parole`; quelle con
// la maiuscola in mezzo a una frase vanno in `nomi` (persone, posti), purché non compaiano
// mai anche in minuscolo: così "Mare" scritto per enfasi non diventa un nome.
function analizzaTesti(elenco) {
  const parole = new Map();
  const maiuscole = new Map();
  for (const p of elenco) {
    for (const trovata of p.testo.matchAll(/\p{L}+/gu)) {
      const parola = trovata[0];
      if (parola.length < 3) continue;
      const minuscola = parola.toLocaleLowerCase('it');
      if (parola === minuscola) {
        if (!PAROLE_VUOTE.has(parola)) parole.set(parola, (parole.get(parola) || 0) + 1);
        continue;
      }
      // Maiuscola a inizio frase: non dice niente.
      const prima = p.testo.slice(0, trovata.index).trimEnd();
      if (!prima || /[.!?:\n]$/.test(prima)) continue;
      if (!PAROLE_VUOTE.has(minuscola)) maiuscole.set(parola, (maiuscole.get(parola) || 0) + 1);
    }
  }
  const nomi = new Map([...maiuscole].filter(([nome]) => !parole.has(nome.toLocaleLowerCase('it'))));
  return { parole, nomi };
}

function disegnaStatistiche() {
  const conteggio = contaTag(posts);
  const tags = tuttiITags();
  if (!tags.includes(tagScelto)) tagScelto = tags[0] || null;
  const { parole, nomi } = analizzaTesti(posts);

  const contenuto = [
    el('div', { className: 'stat-totale' },
      el('strong', { textContent: posts.length }),
      el('span', { textContent: posts.length === 1 ? 'ricordo' : 'ricordi' })),
  ];

  if (!tags.length) {
    contenuto.push(el('p', { className: 'stat-nota', textContent: 'Ancora nessun tag: le statistiche dei tag compaiono quando ne usi qualcuno.' }));
  } else {
    contenuto.push(
      el('h3', { className: 'stat-titolo', textContent: 'Tag più usati' }),
      disegnaClassifica(tags.slice(0, TAG_IN_CLASSIFICA).map((t) => [t, conteggio.get(t)]), tagScelto, scegliTag),
      ...disegnaTagScelto(tagScelto),
    );
  }

  contenuto.push(
    el('h3', { className: 'stat-titolo', textContent: 'Persone e posti più citati' }),
    nomi.size
      ? disegnaClassifica(primi(nomi, PAROLE_IN_CLASSIFICA))
      : el('p', { className: 'stat-nota', textContent: 'Compaiono qui i nomi scritti con la maiuscola nei testi.' }),
    el('h3', { className: 'stat-titolo', textContent: 'Parole più usate' }),
    parole.size
      ? disegnaClassifica(primi(parole, PAROLE_IN_CLASSIFICA))
      : el('p', { className: 'stat-nota', textContent: 'Ancora nessuna parola da contare.' }),
  );
  $('pagina-statistiche').replaceChildren(...contenuto);
}

function disegnaTagScelto(tag) {
  const conTag = posts.filter((p) => p.tags.includes(tag));

  // Ricordi con il tag in ognuno degli ultimi mesi, dal più vecchio
  const adesso = new Date();
  const mesi = [];
  for (let i = MESI_NEL_GRAFICO - 1; i >= 0; i--) {
    const inizio = new Date(adesso.getFullYear(), adesso.getMonth() - i, 1);
    const prefisso = dataDa(inizio.getFullYear(), inizio.getMonth(), 1).slice(0, 8); // 'AAAA-MM-'
    mesi.push({
      nome: inizio.toLocaleDateString('it-IT', { month: 'short' }),
      quanti: conTag.filter((p) => p.data.startsWith(prefisso)).length,
    });
  }
  const massimo = Math.max(1, ...mesi.map((m) => m.quanti));

  const compagni = contaTag(conTag);
  compagni.delete(tag);
  const classificaCompagni = primi(compagni, 10);

  return [
    el('h3', { className: 'stat-titolo', textContent: `${tag} negli ultimi ${MESI_NEL_GRAFICO} mesi` }),
    el('div', { className: 'stat-mesi' }, ...mesi.map((m) => el('div', { className: 'stat-mese' },
      el('span', { className: 'stat-mese-numero', textContent: m.quanti || '' }),
      el('span', { className: 'stat-mese-pista' },
        el('span', { className: 'stat-mese-colonna', style: `height: ${(m.quanti / massimo) * 100}%` })),
      el('span', { className: 'stat-mese-nome', textContent: m.nome })))),
    el('h3', { className: 'stat-titolo', textContent: `Insieme a ${tag}` }),
    classificaCompagni.length
      ? el('div', { className: 'chips' }, ...classificaCompagni.map(([t, n]) => el('button', {
        type: 'button',
        className: 'chip',
        textContent: `${t} · ${n}`,
        onclick: () => scegliTag(t),
      })))
      : el('p', { className: 'stat-nota', textContent: 'Finora non è mai comparso insieme ad altri tag.' }),
  ];
}

// ---------------------------------------------------------------------------
// Calendario
//
// Una scheda del Diario, come l'archivio delle storie di Instagram: i mesi uno sotto l'altro,
// dal corrente in alto fino a quello del primo ricordo. Un giorno con ricordi mostra in piccolo
// la foto di uno di loro (o l'inizio del testo, se nessuno ha foto) col numero sopra; gli altri
// solo il numero. I giorni futuri non si toccano.
// ---------------------------------------------------------------------------

const NOMI_GIORNI = ['L', 'M', 'M', 'G', 'V', 'S', 'D'];

function disegnaCalendario() {
  const adesso = new Date();
  const primo = posts.length ? posts[posts.length - 1].data : oggi(); // posts va dal più recente
  const [annoPrimo, mesePrimo] = primo.split('-').map(Number);
  const mesiDalPrimo = (adesso.getFullYear() - annoPrimo) * 12 + adesso.getMonth() + 1 - mesePrimo;

  const delGiorno = new Map(); // data -> ricordi, dal più recente
  for (const p of posts) {
    if (!delGiorno.has(p.data)) delGiorno.set(p.data, []);
    delGiorno.get(p.data).push(p);
  }
  // Dal mese più vecchio in alto a quello corrente in fondo, dove si apre (calendarioInFondo):
  // salendo si va indietro nel tempo e i giorni calano, senza salti tra la fine di un mese e
  // l'inizio dell'altro (scelta di Simone del 18 dicembre 2026).
  const mesi = [];
  for (let i = Math.max(0, mesiDalPrimo); i >= 0; i--) mesi.push(disegnaMese(adesso.getFullYear(), adesso.getMonth() - i, delGiorno));
  return el('div', { className: 'calendario' }, ...mesi);
}

// Il calendario si apre in fondo, sul mese corrente.
function calendarioInFondo() {
  if (paginaAttuale !== 'diario' || vistaDiario !== 'calendario') return;
  requestAnimationFrame(() => window.scrollTo(0, document.documentElement.scrollHeight));
}

// mese può uscire da 0-11 (per esempio -3): Date lo riporta nell'anno giusto.
function disegnaMese(anno, mese, delGiorno) {
  const inizio = new Date(anno, mese, 1);
  anno = inizio.getFullYear();
  mese = inizio.getMonth();
  const oggiStr = oggi();

  const griglia = el('div', { className: 'mese-griglia' },
    ...NOMI_GIORNI.map((g) => el('span', { className: 'mese-intestazione', textContent: g })));
  const vuoti = (inizio.getDay() + 6) % 7; // la settimana comincia di lunedì
  for (let i = 0; i < vuoti; i++) griglia.append(el('span'));

  const giorniNelMese = new Date(anno, mese + 1, 0).getDate();
  for (let g = 1; g <= giorniNelMese; g++) {
    const data = dataDa(anno, mese, g);
    const ricordi = delGiorno.get(data) || [];
    const giorno = el('button', {
      type: 'button',
      className: 'giorno-cal' + (ricordi.length ? ' con-ricordi' : '') + (data === oggiStr ? ' oggi' : ''),
      ariaLabel: dataLeggibile(data) + (ricordi.length ? ' · ' + (ricordi.length === 1 ? '1 ricordo' : ricordi.length + ' ricordi') : ''),
      disabled: data > oggiStr,
      onclick: () => vaiAlGiorno(data),
    });
    const conFoto = ricordi.find((p) => p.foto.length);
    if (conFoto) {
      const url = URL.createObjectURL(conFoto.foto[0]);
      urlTimeline.push(url);
      giorno.append(el('img', { src: url, alt: '', loading: 'lazy' }));
    } else if (ricordi.length) {
      giorno.append(el('span', { className: 'giorno-cal-testo', textContent: titoloDi(ricordi[0]) || '…' }));
    }
    giorno.append(el('span', { className: 'giorno-cal-numero', textContent: g }));
    if (ricordi.length > 1) giorno.append(el('span', { className: 'giorno-cal-quanti', textContent: ricordi.length }));
    griglia.append(giorno);
  }

  return el('section', { className: 'mese' },
    el('h3', { className: 'mese-titolo', textContent: inizio.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' }) }),
    griglia);
}

// Un giorno con ricordi: li mostra nella griglia (e se è uno solo lo apre). Un giorno con solo
// le scelte di Oggi: apre Oggi. Un giorno vuoto: apre un ricordo nuovo per quel giorno.
function vaiAlGiorno(data) {
  const delGiorno = posts.filter((p) => p.data === data);
  if (!delGiorno.length) {
    if (giornataPiena(giornataDel(data))) apriGiorno(data);
    else { mostraPagina('diario'); apriModulo(null, data); }
    return;
  }
  if (filtroTag && !delGiorno.some((p) => p.tags.includes(filtroTag))) filtroTag = null; // il filtro lo nasconderebbe
  disegnaFiltri();
  mostraPagina('diario');
  if (delGiorno.length === 1) { apriRicordo(delGiorno[0]); return; }
  if (vistaDiario !== 'griglia') { vistaDiario = 'griglia'; $('filtri').hidden = false; disegnaTimeline(); }
  const caselle = [...document.querySelectorAll('.casella-ricordo')].filter((c) => c.dataset.data === data);
  const sopra = document.querySelector('.testata').offsetHeight + 8; // la testata resta in cima e la coprirebbe
  window.scrollTo({ top: caselle[0].getBoundingClientRect().top + window.scrollY - sopra, behavior: 'smooth' });
  for (const c of caselle) {
    c.classList.add('evidenziato');
    setTimeout(() => c.classList.remove('evidenziato'), 1600);
  }
}

// ---------------------------------------------------------------------------
// Archivio
//
// Le cose da ritrovare per tipo: libri, film, idee... Ogni voce è un ricordo
// come gli altri (data, testo, foto, tag; compare nel diario nel suo giorno)
// che in più ha `raccolta` e i `campi` di quella raccolta. Le raccolte stanno
// nel codice, che è pubblico: qui solo nomi generici, il contenuto resta nei dati.
// "Giorni belli" non è una raccolta: sono i giorni con la stella nella pagina Oggi.
// ---------------------------------------------------------------------------

// Tipi di campo: testo (senza tipo), 'data', 'voto' (da 1 a 9, come le scale di Oggi).
// Il primo campo di testo fa da titolo. Le raccolte con `foto` si mostrano a griglia, e
// il loro voto si può collegare a una scala di Oggi (vedi valoriDaArchivio).
const RACCOLTE = [
  { nome: 'Libri', campi: [{ nome: 'Titolo' }, { nome: 'Autore' }, { nome: 'Iniziato il', tipo: 'data' }, { nome: 'Giudizio', tipo: 'voto' }] },
  { nome: 'Film', campi: [{ nome: 'Titolo' }, { nome: 'Voto', tipo: 'voto' }] },
  { nome: 'Persone nuove', campi: [{ nome: 'Nome' }, { nome: 'Dove o come' }] },
  { nome: 'Conversazioni', campi: [{ nome: 'Con chi' }] },
  { nome: 'Idee e intuizioni', campi: [{ nome: 'Titolo' }, { nome: 'Sviluppo' }] },
  { nome: 'Fantasie', campi: [{ nome: 'Titolo' }] },
  { nome: 'Sogni', campi: [{ nome: 'Titolo' }] },
  { nome: 'Scoperte', campi: [{ nome: 'Titolo' }, { nome: 'Fonte' }] },
  { nome: 'Ragionamenti', campi: [{ nome: 'Titolo' }, { nome: 'Conclusione' }] },
  { nome: 'Scatti', foto: true, campi: [{ nome: 'Voto', tipo: 'voto' }, { nome: 'Occasione' }] },
];
const GIORNI_BELLI = 'Giorni belli';

// Le raccolte unite il 20 novembre 2026: una voce col nome vecchio si legge col nuovo (daArchivio).
const RACCOLTE_UNITE = { Idee: 'Idee e intuizioni', Intuizioni: 'Idee e intuizioni', Outfit: 'Scatti' };

// Nell'elenco dell'archivio le raccolte stanno in due riquadri affiancati; quelle fuori dai
// riquadri (Giorni belli in cima, Scatti in fondo) hanno una riga larga tutta loro.
const FAMIGLIE = [
  { nome: 'Dal mondo', icona: '🌍', raccolte: ['Libri', 'Film', 'Persone nuove', 'Conversazioni'] },
  { nome: 'Dalla testa', icona: '🧠', raccolte: ['Idee e intuizioni', 'Fantasie', 'Sogni', 'Scoperte', 'Ragionamenti'] },
];

let raccoltaAperta = null; // la raccolta mostrata; null vuol dire l'elenco delle raccolte
let urlArchivio = []; // URL temporanei delle foto della griglia

const raccoltaChiamata = (nome) => RACCOLTE.find((r) => r.nome === nome);
const vociDi = (nome) => posts.filter((p) => p.raccolta === nome);
const dataBreve = (data) => new Date(data + 'T00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' });

// Il primo voto della raccolta, se è stato dato
function votoDi(post) {
  const raccolta = raccoltaChiamata(post.raccolta);
  const campo = raccolta && raccolta.campi.find((c) => c.tipo === 'voto');
  return campo ? (post.campi || {})[campo.nome] : undefined;
}

function titoloDi(post) {
  const raccolta = raccoltaChiamata(post.raccolta);
  const campo = raccolta && raccolta.campi.find((c) => !c.tipo);
  return (campo && (post.campi || {})[campo.nome]) || post.testo.split('\n')[0] || dataLeggibile(post.data);
}

// "Il nome della rosa · Autore: Eco · Giudizio 8"; senza titolo per gli elenchi, dove il titolo è a parte.
function descrizioneCampi(post, conTitolo = true) {
  const raccolta = raccoltaChiamata(post.raccolta);
  const campi = post.campi || {};
  if (!raccolta) return Object.entries(campi).map(([nome, valore]) => `${nome}: ${valore}`).join(' · ');
  const titolo = raccolta.campi.find((c) => !c.tipo);
  return raccolta.campi.filter((c) => campi[c.nome] && (conTitolo || c !== titolo)).map((c) => {
    if (c.tipo === 'voto') return `${c.nome} ${campi[c.nome]}`;
    if (c.tipo === 'data') return `${c.nome} ${dataBreve(campi[c.nome])}`;
    return c === titolo ? campi[c.nome] : `${c.nome}: ${campi[c.nome]}`;
  }).join(' · ');
}

function apriRaccolta(nome) {
  raccoltaAperta = nome;
  mostraPagina('archivio');
}

function disegnaArchivio() {
  urlArchivio.forEach((u) => URL.revokeObjectURL(u));
  urlArchivio = [];
  if (raccoltaAperta) {
    disegnaRaccolta(raccoltaAperta);
    return;
  }
  const quante = (nome) => (nome === GIORNI_BELLI ? giornate.filter((g) => g.stella).length : vociDi(nome).length);
  const riga = (nome) => el('button', { className: 'raccolta', onclick: () => apriRaccolta(nome) },
    el('span', { className: 'raccolta-nome', textContent: conIcona(nome) }),
    el('span', { className: 'raccolta-numero', textContent: quante(nome) || '' }));
  const inFamiglia = FAMIGLIE.flatMap((f) => f.raccolte);
  const sole = RACCOLTE.map((r) => r.nome).filter((n) => !inFamiglia.includes(n));
  $('pagina-archivio').replaceChildren(
    riga(GIORNI_BELLI),
    el('div', { className: 'famiglie' }, ...FAMIGLIE.map((f) => el('section', { className: 'famiglia' },
      el('h3', { textContent: f.icona + ' ' + f.nome }),
      ...f.raccolte.filter((n) => raccoltaChiamata(n)).map(riga)))),
    ...sole.map(riga));
}

function disegnaRaccolta(nome) {
  const raccolta = raccoltaChiamata(nome);
  const testa = el('div', { className: 'archivio-testa' },
    el('button', { type: 'button', className: 'btn-testo', textContent: '‹ Archivio', onclick: () => { raccoltaAperta = null; mostraPagina('archivio'); } }),
    el('h2', { textContent: conIcona(nome) }),
    raccolta ? el('button', { type: 'button', className: 'btn-testo', textContent: '+ Aggiungi', onclick: () => apriModulo(null, oggi(), nome) }) : el('span'));

  let voci;
  if (nome === GIORNI_BELLI) {
    voci = giornate.filter((g) => g.stella).sort((a, b) => b.data.localeCompare(a.data)).map((g) => {
      const ricordi = posts.filter((p) => p.data === g.data).length;
      return el('button', { className: 'voce-archivio', onclick: () => vaiAlGiorno(g.data) },
        el('strong', { textContent: dataLeggibile(g.data) }),
        el('span', { className: 'voce-archivio-info', textContent: [ricordi ? nRicordi(ricordi) : '', testoScelte(scelteDelGiorno(g.data))].filter(Boolean).join(' · ') }));
    });
  } else if (raccolta && raccolta.foto) {
    voci = [el('div', { className: 'griglia-archivio' }, ...vociDi(nome).map((post) => {
      const casella = el('button', { className: 'foto-archivio', onclick: () => apriModulo(post) });
      if (post.foto.length) {
        const url = URL.createObjectURL(post.foto[0]);
        urlArchivio.push(url);
        casella.append(el('img', { src: url, alt: '', loading: 'lazy' }));
      } else {
        casella.append(el('span', { className: 'foto-archivio-testo', textContent: titoloDi(post) }));
      }
      casella.append(el('span', { className: 'foto-archivio-info', textContent: [dataBreve(post.data), votoDi(post)].filter(Boolean).join(' · ') }));
      return casella;
    }))];
  } else {
    voci = vociDi(nome).map((post) => el('button', { className: 'voce-archivio', onclick: () => apriModulo(post) },
      el('strong', { textContent: titoloDi(post) }),
      el('span', { className: 'voce-archivio-info', textContent: [dataBreve(post.data), descrizioneCampi(post, false)].filter(Boolean).join(' · ') }),
      post.testo ? el('span', { className: 'voce-archivio-testo', textContent: post.testo }) : ''));
  }
  const vuota = !(nome === GIORNI_BELLI ? giornate.some((g) => g.stella) : vociDi(nome).length);
  $('pagina-archivio').replaceChildren(testa,
    vuota
      ? el('p', { className: 'vuoto', textContent: nome === GIORNI_BELLI ? 'Nessun giorno con la stella: si mette nella pagina Oggi, accanto alla data.' : 'Ancora niente. Tocca + Aggiungi.' })
      : '',
    ...voci,
    raccolta && raccolta.foto ? disegnaCollegamento(nome) : '');
}

// Quale scala di Oggi segna il voto di questa raccolta. Si sceglie qui perché le scale
// sono di chi usa il diario e non stanno nel codice.
function disegnaCollegamento(nome) {
  const collegamenti = (impostazioniGruppi && impostazioniGruppi.collegamenti) || {};
  const scale = gruppiAttuali().filter((g) => g.tipo === 'scala').flatMap((g) => g.opzioni.map((voce) => ({ gruppo: g.nome, voce })));
  const chiave = (c) => (c ? c.gruppo + '\n' + c.voce : '');
  const scelta = el('select', {
    onchange: (e) => {
      const nuovi = { ...collegamenti };
      const collegata = scale.find((s) => chiave(s) === e.target.value);
      if (collegata) nuovi[nome] = collegata;
      else delete nuovi[nome];
      salvaImpostazioni({ collegamenti: nuovi });
    },
  }, el('option', { value: '', textContent: 'Nessuna' }), ...scale.map((s) => el('option', { value: chiave(s), textContent: `${s.gruppo} · ${s.voce}` })));
  scelta.value = chiave(collegamenti[nome]);
  return el('label', { className: 'collegamento' }, 'Il voto segna in Oggi la scala', scelta);
}

// ---------------------------------------------------------------------------
// Deposito: la copia dei ricordi fuori dal browser
//
// L'archivio è IndexedDB; in più il diario si tiene allineato con un deposito,
// quando ce n'è uno raggiungibile: le foto in photos/, il resto in
// ricordi/ID.json (con i nomi delle foto al posto delle foto). Più dispositivi
// collegati allo stesso deposito mostrano così lo stesso diario.
//   depositoMac    server.py scrive nella cartella del progetto, sul Mac
//   depositoDrive  le API di Google Drive, cartella "Diario" (vedi drive.js)
// Hanno le stesse operazioni; senza deposito il diario funziona lo stesso e ci
// si riallinea alla prossima occasione.
// ---------------------------------------------------------------------------

const API_FOTO = 'api/foto';
const API_RICORDI = 'api/ricordi';
const URL_PHOTOS = 'photos/';
const URL_RICORDI = 'ricordi/';

let deposito = null; // quello in uso, oppure null
let cartella = null; // Set dei nomi in photos/ sul Mac, oppure null se server.py non risponde
let codaCopia = Promise.resolve(); // una copia alla volta

const nFoto = (n) => (n === 1 ? '1 foto' : `${n} foto`);

async function scarica(url) {
  const risposta = await fetch(url, { cache: 'no-store' });
  if (!risposta.ok) throw new Error(`Non riesco a leggere ${url} (errore ${risposta.status})`);
  return risposta;
}

async function carica(url, contenuto) {
  const risposta = await fetch(url, { method: 'PUT', body: contenuto });
  // 409: nella cartella c'è già (la foto) o ce n'è uno più recente (il ricordo)
  if (!risposta.ok && risposta.status !== 409) throw new Error(`${url} (errore ${risposta.status})`);
}

const depositoMac = {
  dove: 'nella cartella del Mac',
  elencoFoto: async () => new Set(await (await scarica(API_FOTO)).json()),
  elencoRicordi: async () => (await scarica(API_RICORDI)).json(), // { id: modificato }
  caricaFoto: (file) => carica(`${API_FOTO}/${encodeURIComponent(file.name)}`, file),
  caricaRicordo: (ricordo) => carica(`${API_RICORDI}/${ricordo.id}`, JSON.stringify(ricordo)),
  leggiRicordo: async (id) => (await scarica(`${URL_RICORDI}${id}.json`)).json(),
  leggiFoto: async (nome) => (await scarica(URL_PHOTOS + encodeURIComponent(nome))).blob(),
};

async function leggiCartella() {
  try {
    cartella = await depositoMac.elencoFoto();
  } catch {
    cartella = null;
  }
}

// Il Mac se server.py risponde, altrimenti Google Drive se è stato collegato.
async function scegliDeposito() {
  await leggiCartella();
  if (cartella) return depositoMac;
  return driveCollegato() ? depositoDrive : null;
}

// Drive scollegato davvero: Google ha detto di no al rinnovo (succede circa ogni 7 giorni, finché
// il progetto Google è in prova), o il permesso è scaduto da più di ORE_AVVISO_DRIVE ore. Allora
// compare la barra in cima, che si tocca per ricollegare; senza rete per poco non compare.
const ORE_AVVISO_DRIVE = 6;
function driveDaRicollegare() {
  if (!driveCollegato() || deposito === depositoMac || driveTokenValido()) return false;
  const stato = driveStato();
  return !!stato.daRicollegare || (stato.scade || 0) < Date.now() - ORE_AVVISO_DRIVE * 3600000;
}

function mostraStatoDeposito(testo) {
  $('cartella-stato').textContent = testo;
  $('avviso-drive').hidden = !driveDaRicollegare();
  // Il pulsante serve la prima volta e quando Google chiede di confermare di nuovo.
  $('btn-drive').hidden = !driveDisponibile() || deposito === depositoMac || driveTokenValido();
  $('btn-drive').textContent = driveCollegato() ? 'Ricollega Google Drive' : 'Collega Google Drive';
}

// Mette d'accordo il diario e il deposito: carica i ricordi nuovi o modificati qui
// (prima le foto, così un ricordo salvato non ne nomina mai una che non c'è) e prende
// quelli nuovi o modificati altrove. Vince sempre il `modificato` più recente; le
// eliminazioni viaggiano come segnaposto, quindi vale la stessa regola.
// Le copie grandi. Una foto scelta nel modulo si salva in due copie: quella piccola
// (FOTO_LATO_MAX) va nel diario e nel backup, quella grande (FOTO_GRANDE_LATO) aspetta in un
// database a parte, `diario-grandi`, finché la sincronizzazione non la carica sul deposito al
// posto della piccola, con lo stesso nome; poi si butta. Le foto che arrivano dal deposito si
// riducono prima di entrare nel diario. Le copie di foto mai salvate in un ricordo (modulo
// annullato, foto tolta) si buttano dopo GIORNI_COPIE_GRANDI giorni.
const GIORNI_COPIE_GRANDI = 3;
const dbGrandi = new Promise((resolve, reject) => {
  const req = indexedDB.open('diario-grandi', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('foto');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
async function fotoGrandi(modo, operazione) {
  const db = await dbGrandi;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('foto', modo);
    const req = operazione(tx.objectStore('foto'));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

// Senza la copia grande la foto va sul deposito piccola, come prima: per questo gli errori non fermano niente.
async function conservaGrande(file, nome) {
  try {
    const dati = await (await ridimensionaFoto(file, FOTO_GRANDE_LATO, FOTO_GRANDE_QUALITA)).arrayBuffer();
    await fotoGrandi('readwrite', (st) => st.put({ nome, dati, quando: Date.now() }, nome));
  } catch (err) {
    console.error(err);
  }
}

// Le copie in attesa, per nome: { nome, dati, quando }.
async function copieGrandi() {
  try {
    return new Map((await fotoGrandi('readonly', (st) => st.getAll())).map((c) => [c.nome, c]));
  } catch (err) {
    console.error(err);
    return new Map();
  }
}

// Butta le copie già sul deposito e quelle rimaste senza ricordo da qualche giorno.
async function pulisciGrandi(grandi, presenti, nelDiario) {
  const vecchie = Date.now() - GIORNI_COPIE_GRANDI * 86400000;
  const via = [...grandi].filter(([nome, c]) => presenti.has(nome) || (!nelDiario.has(nome) && c.quando < vecchie)).map(([nome]) => nome);
  for (const nome of via) await fotoGrandi('readwrite', (st) => st.delete(nome));
}

// Una foto scaricata dal deposito entra nel diario ridotta, se ridurla serve (come in riduciFoto).
async function perIlDiario(blob) {
  try {
    const ridotta = await ridimensionaFoto(blob);
    if (ridotta.size < blob.size * 0.9) return ridotta;
  } catch (err) {
    console.error(err);
  }
  return blob;
}

async function sincronizza() {
  deposito = await scegliDeposito();
  if (!deposito) {
    mostraStatoDeposito(driveDisponibile()
      ? 'I ricordi sono solo in questo browser. Collega Google Drive per salvarli lì da soli.'
      : 'Nessuna copia fuori dal browser: i ricordi sono solo qui.');
    return;
  }

  if (deposito === depositoDrive && !driveTokenValido()) {
    // Il rinnovo porta via la pagina per un attimo: mai mentre si scrive un ricordo.
    if (await drivePuoRinnovare() && !$('dlg-post').open) {
      driveAccedi(false); // la pagina passa da Google e torna: si riparte da lì
      return;
    }
    mostraStatoDeposito('Google Drive è scollegato per ora: i ricordi restano qui e partono appena si ricollega.');
    return;
  }

  const tutte = posts.flatMap((p) => p.foto);
  const qui = [...posts, ...eliminati, ...recordDellaGiornata()];
  let presi = 0;
  try {
    const presenti = await deposito.elencoFoto();
    const fotoMancanti = tutte.filter((f) => !presenti.has(f.name));
    if (fotoMancanti.length) mostraStatoDeposito(`Copio ${nFoto(fotoMancanti.length)} ${deposito.dove}…`);
    const grandi = await copieGrandi();
    for (const f of fotoMancanti) {
      const grande = grandi.get(f.name);
      await deposito.caricaFoto(grande ? new File([grande.dati], f.name, { type: 'image/jpeg' }) : f);
      presenti.add(f.name);
    }
    await pulisciGrandi(grandi, presenti, new Set(tutte.map((f) => f.name)));

    const salvati = await deposito.elencoRicordi(); // { id: modificato }
    for (const p of qui) {
      if (salvati[p.id] >= p.modificato) continue;
      await deposito.caricaRicordo(p.eliminato ? p : { ...p, foto: p.foto.map((f) => f.name) });
    }

    const modificatoQui = new Map(qui.map((p) => [p.id, p.modificato]));
    for (const id of Object.keys(salvati)) {
      if (!(salvati[id] > (modificatoQui.get(id) || 0))) continue;
      const ricordo = await deposito.leggiRicordo(id);
      await salvaPost(ricordo.eliminato
        ? { id: ricordo.id, eliminato: true, modificato: ricordo.modificato }
        : await daSalvato(ricordo, async (nome) => perIlDiario(await deposito.leggiFoto(nome))));
      presi++;
    }
    mostraStatoDeposito(posts.length
      ? `Allineato con quello che c'è ${deposito.dove}: ${nRicordi(posts.length)} e ${nFoto(tutte.length)}.`
      : `Collegato: i ricordi verranno salvati ${deposito.dove}.`);
  } catch (err) {
    console.error(err);
    mostraStatoDeposito(`Non riesco ad allinearmi con quello che c'è ${deposito.dove}: ${navigator.onLine ? err.message : 'manca la rete'}. Riprovo alla prossima apertura.`);
  }
  // Ridisegna con i ricordi arrivati; la sincronizzazione che ne segue non trova più niente da fare.
  if (presi) await ricarica();
}

// Le foto in photos/ che non stanno in nessun post né nel modulo aperto.
function fotoLibere() {
  if (!cartella) return [];
  const usate = new Set([...posts.flatMap((p) => p.foto), ...formFoto].map((f) => f.name));
  return [...cartella].filter((nome) => !usate.has(nome));
}

async function apriCartella() {
  await leggiCartella(); // nel frattempo Drive può averne portate di nuove
  const libere = fotoLibere();
  $('cartella-griglia').replaceChildren(...libere.map((nome) => el('img', {
    src: URL_PHOTOS + encodeURIComponent(nome),
    alt: nome,
    loading: 'lazy',
    onclick: (e) => { e.target.remove(); prendiDaCartella(nome).catch(mostraErrore); },
  })));
  $('cartella-vuota').hidden = libere.length > 0;
  $('dlg-cartella').showModal();
}

// Nel browser va una copia ridotta con lo stesso nome; in photos/ resta l'originale.
async function prendiDaCartella(nome) {
  const originale = new File([await (await scarica(URL_PHOTOS + encodeURIComponent(nome))).blob()], nome);
  formFoto.push(new File([await ridimensionaFoto(originale)], nome, { type: 'image/jpeg' }));
  disegnaAnteprime();
}

// ---------------------------------------------------------------------------
// Backup
//
// Il backup è uno zip con dentro:
//   diario.json            i post; al posto delle foto ci sono i nomi dei file
//   foto/NOME.jpg          le foto, col nome che hanno nella cartella photos/
// ---------------------------------------------------------------------------

const BACKUP_VERSIONE = 6; // la 1 non aveva l'ora nei post, la 2 né l'umore né le giornate, la 3 né scelte né gruppi, la 4 né scale né conteggi, la 5 né archivio né stelle
const CHIAVE_ULTIMO_BACKUP = 'diario.ultimoBackup';
// Il promemoria si accende una settimana dopo l'ultimo backup, se nel frattempo è cambiato qualcosa:
// così un backup c'è anche quando il Drive si scollega senza che ce ne si accorga.
const GIORNI_PROMEMORIA = 7;

let backupPronto = null; // { file, quando } in attesa di essere salvato dall'utente

const nRicordi = (n) => (n === 1 ? '1 ricordo' : `${n} ricordi`);

function ultimoBackup() {
  try {
    return Number(localStorage.getItem(CHIAVE_ULTIMO_BACKUP)) || 0;
  } catch {
    return 0;
  }
}

function aggiornaStatoBackup() {
  backupPronto = null;
  const ultimo = ultimoBackup();
  const daSalvare = posts.filter((p) => p.modificato > ultimo).length;
  const giorniDaSalvare = giornate.filter((g) => g.modificato > ultimo).length; // anche quello segnato in Oggi
  const cambiati = [daSalvare ? nRicordi(daSalvare) : '', giorniDaSalvare ? (giorniDaSalvare === 1 ? '1 giorno di Oggi' : giorniDaSalvare + ' giorni di Oggi') : ''].filter(Boolean).join(' e ');

  let stato;
  if (!posts.length) {
    stato = 'Non c\'è ancora niente da salvare.';
  } else if (!ultimo) {
    stato = `Non hai ancora fatto un backup: ${nRicordi(posts.length)} da salvare.`;
  } else {
    const quando = new Date(ultimo).toLocaleString('it-IT', { dateStyle: 'long', timeStyle: 'short' });
    stato = `Ultimo backup: ${quando}. ` +
      (cambiati ? `Da allora ${cambiati} tra nuovi e modificati.` : 'È tutto salvato.');
  }
  $('backup-stato').textContent = stato;
  const scaduto = Date.now() - ultimo > GIORNI_PROMEMORIA * 24 * 60 * 60 * 1000;
  $('btn-backup').classList.toggle('da-fare', !!cambiati && scaduto);
  $('btn-esporta').textContent = 'Esporta backup';
  $('btn-esporta').disabled = !posts.length;
}

async function preparaBackup() {
  const quando = Date.now();
  const voci = [];
  const elenco = [...posts, ...recordDellaGiornata()].map((p) => {
    const nomi = p.foto.map((blob) => {
      const nome = 'foto/' + blob.name;
      voci.push({ nome, blob });
      return nome;
    });
    return { ...p, foto: nomi };
  });
  const json = JSON.stringify({ versione: BACKUP_VERSIONE, esportato: new Date(quando).toISOString(), posts: elenco }, null, 2);
  voci.unshift({ nome: 'diario.json', blob: new Blob([json], { type: 'application/json' }) });

  const zip = await creaZip(voci);
  return { file: new File([zip], `diario-backup-${oggi()}.zip`, { type: 'application/zip' }), quando };
}

// Sul telefono apre il foglio di condivisione (Salva su File, Drive...), altrove scarica il file.
function puoCondividere(file) {
  return matchMedia('(pointer: coarse)').matches && !!navigator.canShare && navigator.canShare({ files: [file] });
}

async function consegnaBackup({ file, quando }) {
  if (puoCondividere(file)) {
    try {
      await navigator.share({ files: [file] });
    } catch (err) {
      if (err.name === 'AbortError') return; // l'utente ha chiuso il foglio: backup non fatto
      throw err;
    }
  } else {
    const url = URL.createObjectURL(file);
    el('a', { href: url, download: file.name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  try {
    localStorage.setItem(CHIAVE_ULTIMO_BACKUP, String(quando));
  } catch { /* senza localStorage resta solo il promemoria sempre acceso */ }
  aggiornaStatoBackup();
}

async function esporta() {
  if (backupPronto) return consegnaBackup(backupPronto);

  const btn = $('btn-esporta');
  btn.disabled = true;
  btn.textContent = 'Preparo il backup…';
  try {
    const pronto = await preparaBackup();
    if (puoCondividere(pronto.file)) {
      // La condivisione deve partire da un tocco: serve un secondo tocco sul pulsante.
      backupPronto = pronto;
      btn.textContent = `Salva il file (${(pronto.file.size / 1048576).toFixed(1)} MB)`;
      btn.disabled = false;
    } else {
      await consegnaBackup(pronto);
    }
  } catch (err) {
    aggiornaStatoBackup();
    throw err;
  }
}

async function importa(file) {
  const voci = await leggiZip(file);
  if (!voci.has('diario.json')) throw new Error('Il file non è un backup del diario');
  const dati = JSON.parse(await voci.get('diario.json').text());
  if (!Array.isArray(dati.posts)) throw new Error('Il file non è un backup del diario');
  if (dati.versione > BACKUP_VERSIONE) throw new Error('Backup creato da una versione più recente dell\'app');

  if (!confirm(`Il backup contiene ${nRicordi(dati.posts.length)}.\n` +
    'Quelli che mancano vengono aggiunti; nessun ricordo viene cancellato. Procedo?')) return;

  await unisci(dati.posts, (nome) => {
    if (!voci.has(nome)) throw new Error('Nel backup manca la foto ' + nome);
    return voci.get(nome);
  });
}

// Da un ricordo salvato fuori dall'archivio (backup o deposito), dove `foto` è un elenco
// di nomi, a un post: leggiFoto(nome) restituisce il contenuto di una foto.
async function daSalvato(ricordo, leggiFoto) {
  if (ricordo.tipo) return ricordo;
  const foto = [];
  for (const nome of ricordo.foto) {
    foto.push(new File([await leggiFoto(nome)], nome.split('/').pop(), { type: 'image/jpeg' }));
  }
  return { ...ricordo, ora: ricordo.ora || '', umore: ricordo.umore || '', foto };
}

// Aggiunge i ricordi che mancano; se uno esiste già (anche eliminato) vince la versione
// modificata più di recente.
async function unisci(ricordi, leggiFoto) {
  const esistenti = new Map([...posts, ...eliminati, ...recordDellaGiornata()].map((p) => [p.id, p]));
  let aggiunti = 0, aggiornati = 0, invariati = 0;
  for (const p of ricordi) {
    const attuale = esistenti.get(p.id);
    if (attuale && attuale.modificato >= p.modificato) { invariati++; continue; }

    await salvaPost(await daSalvato(p, leggiFoto));
    attuale && !attuale.eliminato ? aggiornati++ : aggiunti++;
  }
  await ricarica();
  alert(`Fatto: ${aggiunti} aggiunti, ${aggiornati} aggiornati, ${invariati} già presenti.`);
}

// ---------------------------------------------------------------------------
// Eventi
// ---------------------------------------------------------------------------

$('btn-backup').onclick = () => { aggiornaStatoBackup(); $('dlg-backup').showModal(); };
$('btn-chiudi-backup').onclick = () => $('dlg-backup').close();
$('btn-esporta').onclick = () => esporta().catch(mostraErrore);
$('campo-importa').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) importa(file).catch(mostraErrore);
});

$('btn-nuovo').onclick = () => apriModulo();
$('btn-menu').onclick = () => $('dlg-menu').showModal();
// Toccare fuori dal menu (sull'ombra) lo chiude.
$('dlg-menu').onclick = (e) => { if (e.target === $('dlg-menu')) $('dlg-menu').close(); };
$('btn-annulla').onclick = annullaModulo;
// Esc (o il gesto per chiudere) sul modulo vale come Annulla. Attenzione: anche il campo delle
// foto manda un 'cancel' quando si chiude la libreria senza sceglierne, e arriva fin qui:
// quello va ignorato, se no si perdeva quello che si stava scrivendo.
$('dlg-post').addEventListener('cancel', (e) => {
  if (e.target !== $('dlg-post')) return;
  e.preventDefault();
  annullaModulo();
});

// Il pannello degli eventi si chiude anche toccando fuori.
$('dlg-evento').onclick = (e) => { if (e.target === $('dlg-evento')) $('dlg-evento').close(); };

// Ogni cambiamento nel modulo aggiorna la bozza (appena dopo, quando i tocchi hanno fatto effetto).
$('form-post').addEventListener('input', () => setTimeout(salvaBozza));
$('campo-luogo').addEventListener('input', disegnaLuogoModulo);
// Cambiando la data del ricordo cambiano gli eventi da proporre.
$('campo-data').addEventListener('change', disegnaEventoModulo);
$('form-post').addEventListener('click', () => setTimeout(salvaBozza));
$('form-post').addEventListener('change', () => setTimeout(salvaBozza));

$('form-post').addEventListener('submit', (e) => {
  e.preventDefault();
  salvaModulo().catch(mostraErrore);
});

$('btn-elimina').onclick = async () => {
  if (!inModifica || !confirm('Eliminare questo ricordo? Non si può annullare.')) return;
  try {
    await salvaPost({ id: inModifica.id, eliminato: true, modificato: Date.now() });
    chiudiModulo();
    await ricarica();
  } catch (err) {
    mostraErrore(err);
  }
};

$('campo-foto').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  for (const file of files) {
    try {
      // Il nome si dà subito, così la copia grande e la bozza sanno di quale foto si parla.
      const nome = `${$('campo-data').value || oggi()}_${nuovoId()}.jpg`;
      formFoto.push(new File([await ridimensionaFoto(file)], nome, { type: 'image/jpeg' }));
      await conservaGrande(file, nome);
    } catch (err) {
      mostraErrore(err);
    }
  }
  disegnaAnteprime();
  salvaBozza(); // le foto appena scelte vanno subito nella bozza
});

// Tornando sul diario da un'altra app o scheda ci si riallinea col deposito.
document.addEventListener('visibilitychange', () => {
  ricordaSblocco(); // sia uscendo sia tornando: un rinnovo di Drive subito dopo non chiede il PIN
  if (document.visibilityState === 'visible' && !$('dlg-post').open) codaCopia = codaCopia.then(sincronizza);
});
$('btn-drive').onclick = () => driveAccedi(true);
$('avviso-drive').onclick = () => { if (!$('dlg-post').open) driveAccedi(true); };
$('btn-cartella').onclick = () => apriCartella().catch(mostraErrore);
$('btn-chiudi-cartella').onclick = () => $('dlg-cartella').close();

$('campo-tag').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ',') {
    e.preventDefault(); // Invio qui aggiunge il tag, non salva il post
    aggiungiTag(e.target.value);
  }
});
$('campo-tag').addEventListener('input', disegnaTagModulo);

$('campo-umore').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault(); // Invio qui sceglie l'umore, non salva il post
    scegliUmore(e.target.value);
  }
});

$('campo-raccolta').onchange = (e) => {
  formRaccolta = e.target.value;
  disegnaRaccoltaModulo();
};

$('dlg-foto').onclick = () => $('dlg-foto').close();
// Il ricordo aperto si chiude anche toccando fuori, dove c'è lo sfondo.
$('dlg-ricordo').onclick = (e) => { if (e.target === $('dlg-ricordo')) $('dlg-ricordo').close(); };

function mostraErrore(err) {
  console.error(err);
  alert('Qualcosa è andato storto: ' + (err && err.message ? err.message : err));
}

// Chiede al browser di non cancellare i dati del diario quando lo spazio scarseggia.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// Permette di aprire il diario senza rete. Esiste solo su HTTPS e su localhost.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);

// Il gesto "indietro" (scorrere dal bordo sinistro su iPhone) non deve portare fuori dal diario,
// dove c'erano per esempio le pagine di Google del rinnovo, che lo ricaricavano (e chiedevano
// il PIN). C'è sempre una voce in più nella cronologia: "indietro" la consuma, la si rimette e
// si fa la cosa che ci si aspetta: chiudere quello che è aperto, o in Oggi il giorno prima.
history.pushState({ diario: true }, '');
window.addEventListener('popstate', () => {
  history.pushState({ diario: true }, '');
  for (const id of ['dlg-foto', 'dlg-evento', 'dlg-ricordo', 'dlg-menu', 'dlg-backup', 'dlg-cartella']) {
    if ($(id).open) { $(id).close(); return; }
  }
  if ($('dlg-post').open) return; // il modulo si chiude solo con Annulla o Salva
  if (paginaAttuale === 'oggi') spostaGiorno(-1);
});

disegnaMenu();
mostraPagina('home');
// Finché non si sa se c'è un PIN la pagina resta nascosta (classe in-apertura, in index.html).
ricarica()
  .then(() => {
    if (pinAttivo() && !sbloccatoDaPoco()) { mostraBlocco(); return; }
    sbloccato = true;
    ricordaSblocco();
    riprendiBozza();
  })
  .catch(mostraErrore)
  .finally(() => document.body.classList.remove('in-apertura'));
