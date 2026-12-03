// Publicar como aplicación web: ejecutar como propietario; acceso público al endpoint.
// La solicitud sólo se acepta con SIAT_MAILAPP_HMAC_KEY en Propiedades del script.
function doPost(e) {
  var output = { status: 'REJECTED' };
  try {
    var envelope = JSON.parse(e.postData.contents);
    var secret = PropertiesService.getScriptProperties().getProperty('SIAT_MAILAPP_HMAC_KEY');
    if (!secret || secret.length < 32) throw Error('CONFIGURATION');
    if (!/^\d{13}$/.test(String(envelope.timestamp)) || Math.abs(Date.now() - Number(envelope.timestamp)) > 300000
        || !/^[0-9a-f-]{36}$/i.test(String(envelope.nonce)) || !/^[0-9a-f]{64}$/i.test(String(envelope.signature))) throw Error('EXPIRED');
    var signed = envelope.timestamp + '\n' + envelope.nonce + '\n' + envelope.body;
    var expected = Utilities.computeHmacSha256Signature(signed, secret)
      .map(function (value) { return ('0' + (value & 255).toString(16)).slice(-2); }).join('');
    var mismatch = 0;
    for (var i = 0; i < 64; i++) mismatch |= expected.charCodeAt(i) ^ envelope.signature.charCodeAt(i);
    if (mismatch) throw Error('SIGNATURE');
    var request = JSON.parse(envelope.body);
    if (!/^[0-9a-f-]{36}$/i.test(String(request.deliveryId)) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(request.to))
        || request.subject !== 'Tu factura electrónica | NAUVOO IMPORTADORES'
        || !/^factura-[0-9]+\.pdf$/.test(String(request.filename))
        || typeof request.pdfBase64 !== 'string' || request.pdfBase64.length > 11000000) throw Error('PAYLOAD');
    var bytes = Utilities.base64Decode(request.pdfBase64);
    if (bytes.length < 4 || bytes.length > 8000000 || String.fromCharCode.apply(null, bytes.slice(0, 4)) !== '%PDF') throw Error('PDF');
    var lock = LockService.getScriptLock();
    lock.waitLock(5000);
    try {
      var props = PropertiesService.getScriptProperties();
      // Retención acotada; la tabla de entregas de NUVOO conserva la idempotencia permanente.
      var old = props.getProperties();
      Object.keys(old).forEach(function (key) {
        if (key.indexOf('nonce:') === 0 && Date.now() - Number(old[key]) > 600000) props.deleteProperty(key);
        if (key.indexOf('delivery:') === 0) {
          var item = String(old[key]).split(':');
          if (item.length === 2 && Date.now() - Number(item[1]) > 2592000000) props.deleteProperty(key);
        }
      });
      var nonceKey = 'nonce:' + envelope.nonce;
      var deliveryKey = 'delivery:' + request.deliveryId;
      if (props.getProperty(nonceKey) || props.getProperty(deliveryKey)) throw Error('REPLAY');
      if (MailApp.getRemainingDailyQuota() < 1) throw Error('QUOTA');
      // Registrar antes del envío: una respuesta incierta requiere revisión, nunca un reenvío ciego.
      props.setProperties((function () { var p = {}; p[nonceKey] = String(Date.now()); p[deliveryKey] = 'INCIERTO:' + Date.now(); return p; })());
      var pdf = Utilities.newBlob(bytes, 'application/pdf', request.filename);
      MailApp.sendEmail({ to: request.to, subject: request.subject, body: request.text, attachments: [pdf], name: 'NAUVOO IMPORTADORES' });
      props.setProperty(deliveryKey, 'ENVIADO:' + Date.now());
      output = { status: 'SENT', receipt: request.deliveryId };
    } finally { lock.releaseLock(); }
  } catch (error) {
    // No registrar cuerpo, destinatario, PDF, firma ni clave en logs.
    output = { status: String(error.message || '').replace(/[^A-Z_]/g, '').slice(0, 32) || 'REJECTED' };
  }
  return ContentService.createTextOutput(JSON.stringify(output)).setMimeType(ContentService.MimeType.JSON);
}
