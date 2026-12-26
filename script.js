const firebaseConfig = {
  apiKey: 'AIzaSyBZdRAPi_Ymypy5q0KyO31RupaETBAYelI',
  authDomain: 'serraconecta-1737c.firebaseapp.com',
  projectId: 'serraconecta-1737c',
};

let firestore;
function carregarFirestore() {
  if (!firestore) {
    firestore = Promise.all([
      import('https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js'),
    ])
      .then(([{ initializeApp }, fs]) => ({ db: fs.getFirestore(initializeApp(firebaseConfig)), fs }))
      .catch((err) => { firestore = undefined; throw err; });
  }
  return firestore;
}

const form = document.getElementById('leadForm');
const formMsg = document.getElementById('formMsg');
const waBtn = document.getElementById('whatsappForm');

['focusin', 'pointerdown'].forEach((evento) => {
  form.addEventListener(evento, () => { carregarFirestore().catch(() => {}); }, { once: true });
});

// Data de hoje no fuso do visitante (toISOString sozinho usa UTC e, à noite
// no Brasil, já devolveria o dia seguinte).
function todayISO() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

form.querySelectorAll('input[type="date"]').forEach((field) => {
  field.min = todayISO();
});

// ── Campos condicionais ──
// Cada bloco opcional é um <fieldset>: escondido fica também desabilitado,
// então seus campos não entram na validação nem no FormData.
function setGroup(id, visible) {
  const group = document.getElementById(id);
  group.hidden = !visible;
  group.disabled = !visible;
}

function syncForm() {
  const f = form.elements;
  const isTransfer = f.service.value === 'transfer';
  const roundTrip = isTransfer && f.roundTrip.checked;
  const hasFlight = isTransfer && f.hasFlight.checked;

  setGroup('transferFields', isTransfer);
  setGroup('returnFields', roundTrip);
  setGroup('flightFields', hasFlight);
  setGroup('returnFlightFields', hasFlight && roundTrip);
  setGroup('tourFields', !isTransfer || f.addTour.checked);
  setGroup('childrenAgesFields', Number(f.children.value) > 0);

  document.getElementById('flightTitle').textContent = roundTrip ? 'Voo de ida' : 'Dados do voo';
  f.tourPickup.required = !isTransfer;
  document.getElementById('tourPickupLabel').textContent = isTransfer ? 'Local de embarque' : 'Local de embarque *';
  f.returnDate.min = f.date.value || todayISO();
}

form.addEventListener('change', syncForm);
form.addEventListener('input', syncForm);
syncForm();

// ── Filtro de engajamento ──
// Um clique no WhatsApp no primeiro segundo de página (ou sem nenhuma
// rolagem) tem grande chance de ser acidental, criança no celular dos pais,
// ou clique de curiosidade em anúncio — não uma intenção real de compra.
// Contar isso como "conversion" no Google Ads ensina o lance automático a
// buscar mais desse tipo de clique. Por isso só disparamos a conversão
// depois de um tempo mínimo de permanência + alguma rolagem na página.
const pageLoadTime = Date.now();
const MIN_ENGAGED_MS = 8000;
let hasScrolled = false;
window.addEventListener('scroll', function () {
  hasScrolled = true;
}, { once: true, passive: true });

function isEngagedVisit() {
  return (Date.now() - pageLoadTime) >= MIN_ENGAGED_MS && hasScrolled;
}

function trackWhatsAppConversion() {
  if (!isEngagedVisit()) return;
  if (typeof gtag !== 'undefined') {
    gtag('event', 'conversion', {
      'send_to': 'AW-18213765427/aRJaCL62_bgcELOCgO1D',
      'value': 1.0,
      'currency': 'BRL'
    });
  }
}

document.querySelectorAll('a[href*="wa.me"]').forEach(function(btn) {
  btn.addEventListener('click', trackWhatsAppConversion);
});

function telefoneValido(valor) {
  const texto = valor.trim();
  if (!/^[+\d\s().-]+$/.test(texto)) return false;
  const digitos = texto.replace(/\D/g, '');
  if (texto.startsWith('+') || texto.startsWith('00')) return digitos.length >= 8 && digitos.length <= 15;
  return /^(55)?\d{10,11}$/.test(digitos);
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();

  const raw = Object.fromEntries(new FormData(form).entries());

  // Honeypot: campo invisível que só um bot preencheria
  if (raw.website) {
    formMsg.textContent = 'Mensagem enviada! Em breve entraremos em contato. 🙏';
    form.reset();
    return;
  }

  if ((raw.name || '').trim().length < 3) {
    formMsg.textContent = 'Por favor, informe seu nome completo.';
    return;
  }

  if (!telefoneValido(raw.whatsapp || '')) {
    formMsg.textContent = 'Informe um WhatsApp válido com DDD, ex: (54) 99999-9999. De fora do Brasil, use + e o código do país.';
    return;
  }

  const pedido = montarPedido(raw);

  const today = todayISO();
  const datas = [pedido.transfer?.data, pedido.transfer?.data_volta, pedido.city_tour?.data].filter(Boolean);
  if (!datas.length || datas.some((d) => d < today)) {
    formMsg.textContent = 'Escolha uma data igual ou posterior a hoje.';
    return;
  }

  if (pedido.transfer?.data_volta && pedido.transfer.data_volta < pedido.transfer.data) {
    formMsg.textContent = 'A data da volta deve ser igual ou posterior à data da ida.';
    return;
  }

  // Envio muito rápido após carregar a página (menos do que o tempo humano
  // de preencher o formulário) indica preenchimento automatizado/bot.
  if ((Date.now() - pageLoadTime) < 5000) {
    formMsg.textContent = 'Por favor, revise os dados e envie novamente.';
    return;
  }

  formMsg.textContent = 'Enviando...';

  const lead = {
    ...pedido,
    data_desejada: pedido.transfer?.data || pedido.city_tour?.data || '',
    destino: pedido.transfer
      ? [pedido.transfer.origem, pedido.transfer.destino].filter(Boolean).join(' → ')
      : `City Tour — ${pedido.city_tour.roteiro}`,
    status: 'novo',
    created_at: new Date().toISOString(),
  };

  // Salva no Firestore (painel Meu Executivo Gramado)
  try {
    const { db, fs } = await carregarFirestore();
    await fs.addDoc(fs.collection(db, 'leads'), lead);
  } catch (err) {
    console.error('Firestore:', err);
  }

  // Rastreamento de conversão Google Ads
  if (typeof gtag !== 'undefined') {
    gtag('event', 'conversion', {
      'send_to': 'AW-18213765427/aRJaCL62_bgcELOCgO1D',
      'value': 1.0,
      'currency': 'BRL'
    });
  }

  // Abre WhatsApp com a mensagem
  openWhatsApp(pedido);
  formMsg.textContent = 'Mensagem enviada! Em breve entraremos em contato. 🙏';
  form.reset();
  syncForm();
});

// Remove chaves vazias; devolve undefined se não sobrar nada (o Firestore
// rejeita undefined, então blocos vazios simplesmente não são gravados).
function compact(obj) {
  const entries = Object.entries(obj).filter(([, v]) => v !== '' && v !== undefined && v !== false);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function plural(n, singular, pluralForm) {
  return `${n} ${n === 1 ? singular : pluralForm}`;
}

function montarPedido(raw) {
  const t = (v) => (v || '').trim();
  const isTransfer = raw.service === 'transfer';
  const hasTour = !isTransfer || raw.addTour === 'on';
  const roundTrip = isTransfer && raw.roundTrip === 'on';

  const adultos = Number(raw.adults) || 0;
  const criancas = Number(raw.children) || 0;
  const idades = criancas > 0 ? t(raw.childrenAges) : '';
  let passageiros = plural(adultos, 'adulto', 'adultos');
  if (criancas > 0) {
    passageiros += `, ${plural(criancas, 'criança', 'crianças')}${idades ? ` (${idades})` : ''}`;
  }

  return compact({
    nome: t(raw.name),
    telefone: t(raw.whatsapp),
    servico: isTransfer ? (hasTour ? 'transfer_city_tour' : 'transfer') : 'city_tour',
    passageiros,
    adultos,
    criancas,
    idades_criancas: idades,
    transfer: isTransfer ? compact({
      origem: t(raw.origin),
      destino: t(raw.destination),
      data: raw.date,
      hora: raw.time,
      ida_volta: roundTrip,
      data_volta: roundTrip ? raw.returnDate : '',
    }) : undefined,
    voo_ida: compact({
      companhia: t(raw.flightAirline),
      numero: t(raw.flightNumber).toUpperCase(),
      horario: raw.flightTime,
    }),
    voo_volta: compact({
      companhia: t(raw.returnFlightAirline),
      numero: t(raw.returnFlightNumber).toUpperCase(),
      horario: roundTrip ? raw.returnTime : '',
    }),
    city_tour: hasTour ? compact({
      roteiro: raw.tourRoute,
      data: raw.tourDate,
      embarque: t(raw.tourPickup),
    }) : undefined,
    mensagem: t(raw.message),
  });
}

function formatDateBR(iso, time) {
  if (!iso) return '';
  const date = iso.split('-').reverse().join('/');
  return time ? `${date} às ${time}` : date;
}

function buildWhatsAppMessage(p) {
  const TITULOS = {
    transfer: 'TRANSFER',
    city_tour: 'CITY TOUR',
    transfer_city_tour: 'TRANSFER + CITY TOUR',
  };
  const blocks = [`*NOVO ORÇAMENTO — ${TITULOS[p.servico]}*`];
  const line = (label, value) => (value ? `${label}: ${value}` : '');
  const addBlock = (title, lines) => {
    const filled = lines.filter(Boolean);
    if (filled.length) blocks.push(`*${title}*\n${filled.join('\n')}`);
  };
  const flightLines = (voo) => [
    line('Companhia', voo.companhia),
    line('Número', voo.numero),
    line('Horário', voo.horario),
  ];

  addBlock('Cliente', [
    line('Nome', p.nome),
    line('WhatsApp', p.telefone),
    line('Passageiros', p.passageiros),
  ]);

  if (p.transfer) {
    const tr = p.transfer;
    addBlock('Transfer', [
      line('Origem', tr.origem),
      line('Destino', tr.destino),
      line(tr.ida_volta ? 'Ida' : 'Data', formatDateBR(tr.data, tr.hora)),
      line('Volta', formatDateBR(tr.data_volta)),
    ]);
  }

  if (p.voo_ida) addBlock(p.transfer?.ida_volta ? 'Voo de ida' : 'Voo', flightLines(p.voo_ida));
  if (p.voo_volta) addBlock('Voo de volta', flightLines(p.voo_volta));

  if (p.city_tour) {
    const ct = p.city_tour;
    addBlock('City Tour', [
      line('Roteiro', ct.roteiro),
      line('Data', formatDateBR(ct.data)),
      line('Embarque', ct.embarque),
    ]);
  }

  addBlock('Observações', [p.mensagem]);

  return blocks.join('\n\n');
}

function openWhatsApp(pedido) {
  const phone = '5554992436396';
  const text = encodeURIComponent(buildWhatsAppMessage(pedido));
  const url = `https://wa.me/${phone}?text=${text}`;
  if (waBtn) waBtn.href = url;
  window.open(url, '_blank');
}
