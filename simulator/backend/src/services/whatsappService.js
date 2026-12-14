
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

const whatsapp = new Client({
  authStrategy: new LocalAuth({
    clientId: 'medresq'
  }),
  puppeteer: {
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  }
});

let isReady = false;
let isInitializing = false;

// WhatsApp connection events
whatsapp.on('qr', (qr) => {
  console.log('\n[WhatsApp] Scan this QR code using Linked Devices:\n');
  qrcode.generate(qr, { small: true });
});

whatsapp.on('authenticated', () => {
  console.log('[WhatsApp] Authentication successful.');
});

whatsapp.on('ready', () => {
  isReady = true;
  isInitializing = false;
  console.log('[WhatsApp] MedResQ connected successfully.');
});

whatsapp.on('auth_failure', (error) => {
  isReady = false;
  isInitializing = false;
  console.error('[WhatsApp] Authentication failed:', error);
});

whatsapp.on('disconnected', (reason) => {
  isReady = false;
  isInitializing = false;
  console.log('[WhatsApp] Disconnected:', reason);
});

// Initialize WhatsApp only once
function initializeWhatsApp() {
  if (isInitializing || isReady) {
    return;
  }

  isInitializing = true;

  whatsapp.initialize().catch((error) => {
    isInitializing = false;
    console.error('[WhatsApp] Initialization error:', error);
  });
}

// Format Pakistan phone number
function formatPhoneNumber(phoneNumber) {
  let number = String(phoneNumber || '').replace(/\D/g, '');

  if (number.startsWith('0')) {
    number = '92' + number.substring(1);
  }

  if (!/^92\d{10}$/.test(number)) {
    throw new Error('Invalid Pakistan WhatsApp phone number.');
  }

  return number;
}

// Send WhatsApp message
async function sendMessage(phoneNumber, messageText) {
  if (!isReady) {
    throw new Error('WhatsApp is not connected yet.');
  }

  if (!messageText || !messageText.trim()) {
    throw new Error('Message cannot be empty.');
  }

  const number = formatPhoneNumber(phoneNumber);

  // Resolve the WhatsApp account before sending
  const numberId = await whatsapp.getNumberId(number);

  if (!numberId) {
    throw new Error('This number is not registered on WhatsApp.');
  }

  const result = await whatsapp.sendMessage(
    numberId._serialized,
    messageText
  );

  console.log('[WhatsApp] Message sent successfully.');

  return result;
}

// Send hospital assignment notification
async function sendHospitalNotification({
  hospitalName,
  incidentId,
  emergencyType,
  severity,
  location,
  latitude,
  longitude
}) {
  const recipient = process.env.HOSPITAL_WHATSAPP_NUMBER;

  if (!recipient) {
    throw new Error('HOSPITAL_WHATSAPP_NUMBER is missing in .env');
  }

  const mapLink =
    Number.isFinite(Number(latitude)) &&
    Number.isFinite(Number(longitude))
      ? `https://www.google.com/maps?q=${latitude},${longitude}`
      : 'Location coordinates unavailable';

  const message = `
🚨 *MedResQ - Hospital Assignment Alert*

A new emergency incident has been assigned to:

🏥 *Hospital:* ${hospitalName || 'Not specified'}

🆔 *Incident ID:* ${incidentId || 'Not available'}

🚑 *Emergency:* ${emergencyType || 'Not specified'}

⚠️ *Severity:* ${severity || 'Not specified'}

📍 *Location:* ${location || 'Not available'}

🗺️ *Google Maps:*
${mapLink}

The dispatcher has assigned this incident to your hospital.

Please review the emergency assignment.

_MedResQ - AI-Assisted Emergency Response System_
_Demonstration notification only._
`.trim();

  return sendMessage(recipient, message);
}

module.exports = {
  initializeWhatsApp,
  sendMessage,
  sendHospitalNotification,
  isWhatsAppReady: () => isReady
};
