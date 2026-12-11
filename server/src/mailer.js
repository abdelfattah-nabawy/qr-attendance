'use strict';
/**
 * إرسال البريد — قابل للتبديل بالكامل من متغيّرات البيئة:
 *
 *  MAIL_MODE=dev   (الافتراضي بدون SMTP): لا يُرسل شيء، والرمز يظهر للمدير في لوحة المراجعة.
 *                  مفيد لتجربة التسجيل كاملًا قبل وجود حساب بريد.
 *  MAIL_MODE=smtp  إرسال حقيقي عبر SMTP:
 *                  SMTP_HOST, SMTP_PORT (587), SMTP_SECURE (false/true), SMTP_USER, SMTP_PASS, MAIL_FROM
 *                  مثال Gmail: SMTP_HOST=smtp.gmail.com, SMTP_PORT=587, SMTP_SECURE=false,
 *                  SMTP_USER=you@gmail.com, SMTP_PASS=<App Password من إعدادات أمان حساب جوجل>
 *
 * ملاحظة: لا يُسجَّل رمز التحقق في السجلات أبدًا في وضع الإنتاج.
 */
const nodemailer = require('nodemailer');
const config = require('./config');

let transport = null;
let transportError = null;

function getTransport() {
  if (config.mail.mode !== 'smtp') return null;
  if (transport || transportError) return transport;
  try {
    transport = nodemailer.createTransport({
      host: config.mail.smtp.host,
      port: config.mail.smtp.port,
      secure: config.mail.smtp.secure,
      auth: { user: config.mail.smtp.user, pass: config.mail.smtp.pass },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000
    });
  } catch (err) {
    transportError = err;
    console.error('[بريد] تعذّر إنشاء اتصال SMTP:', err.message);
  }
  return transport;
}

/** يتحقق من إعدادات SMTP عند بدء التشغيل (لا يمنع الإقلاع) */
async function verify() {
  if (config.mail.mode !== 'smtp') return { ok: true, mode: 'dev' };
  const tx = getTransport();
  if (!tx) return { ok: false, mode: 'smtp', error: transportError ? transportError.message : 'no transport' };
  try {
    await tx.verify();
    console.log('[بريد] اتصال SMTP سليم.');
    return { ok: true, mode: 'smtp' };
  } catch (err) {
    console.error('[بريد] فشل التحقق من SMTP:', err.message);
    return { ok: false, mode: 'smtp', error: err.message };
  }
}

/**
 * يرسل رسالة. لا يرمي استثناءً أبدًا: يعيد { ok, mode, error } حتى يستطيع المسار
 * أن يخبر الطالب بما حدث بدل أن يسقط بخطأ 500.
 */
async function sendMail({ to, subject, text, html }) {
  if (config.mail.mode !== 'smtp') {
    if (!config.isProd) console.log(`[بريد/تطوير] إلى ${to} — ${subject}`);
    return { ok: true, mode: 'dev', skipped: true };
  }
  const tx = getTransport();
  if (!tx) return { ok: false, mode: 'smtp', error: transportError ? transportError.message : 'SMTP غير مهيّأ' };
  try {
    const info = await tx.sendMail({ from: config.mail.from, to, subject, text, html });
    return { ok: true, mode: 'smtp', messageId: info.messageId };
  } catch (err) {
    console.error('[بريد] فشل الإرسال إلى', to, '-', err.message);
    return { ok: false, mode: 'smtp', error: err.message };
  }
}

function verificationEmail({ name, code, minutes }) {
  const subject = `رمز تأكيد حسابك — حضور (${code})`;
  const text = [
    `أهلًا ${name},`,
    '',
    `رمز تأكيد بريدك في نظام حضور: ${code}`,
    `الرمز صالح لمدة ${minutes} دقيقة، ويُستخدم مرة واحدة.`,
    '',
    'لو لم تطلب إنشاء الحساب، تجاهل هذه الرسالة ولن يُفعّل الحساب.',
    '',
    'حضور — نظام حضور المحاضرات بالـ QR'
  ].join('\n');
  const html = `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#eef2f7;padding:24px">
  <div style="max-width:460px;margin:0 auto;background:#fff;border-radius:16px;padding:26px;border:1px solid #e2e8f0">
    <p style="margin:0 0 6px;font-size:13px;color:#64748b">حضور — نظام حضور المحاضرات</p>
    <h2 style="margin:0 0 14px;font-size:19px;color:#0b1220">تأكيد البريد الإلكتروني</h2>
    <p style="margin:0 0 6px;font-size:14px;color:#1e293b">أهلًا ${escapeHtml(name)},</p>
    <p style="margin:0 0 18px;font-size:14px;color:#1e293b">استخدم الرمز التالي لتأكيد بريدك وإكمال تسجيل الحساب:</p>
    <div style="direction:ltr;text-align:center;font-size:34px;font-weight:800;letter-spacing:12px;color:#0d7a6f;background:#e6f4f2;border-radius:12px;padding:14px 10px 14px 20px">${code}</div>
    <p style="margin:18px 0 0;font-size:12.5px;color:#64748b">الرمز صالح ${minutes} دقيقة ويُستخدم مرة واحدة فقط.</p>
    <p style="margin:6px 0 0;font-size:12.5px;color:#64748b">لو لم تطلب إنشاء الحساب، تجاهل هذه الرسالة.</p>
  </div>
</div>`;
  return { subject, text, html };
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { sendMail, verificationEmail, verify, mode: () => config.mail.mode };
