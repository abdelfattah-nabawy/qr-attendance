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

/**
 * إيميل إنذار الغياب — بيتبعت أول مرة بس لما الطالب يعدّي حد الغياب في مادة.
 * (الإشعار نفسه في قاعدة البيانات واحد لكل طالب ومادة، فمفيش تكرار.)
 */
function warningEmail({ name, lecture, absent, threshold, url }) {
  const subject = `تنبيه غياب في ${lecture} — حضور`;
  const text = [
    `أهلًا ${name},`,
    '',
    `عدد غيابك في مادة ${lecture} بقى ${absent}، والحد المسموح ${threshold} غياب.`,
    'راجع شئون الطلاب قبل ما توصل للحرمان.',
    url ? 'تفاصيل حسابك: ' + url : '',
    '',
    'حضور — نظام حضور المحاضرات بالـ QR'
  ].filter((l) => l !== null).join('\n');
  const html = `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#eef2f7;padding:24px">
  <div style="max-width:480px;margin:0 auto;background:#fff;border-radius:16px;padding:26px;border:1px solid #e2e8f0">
    <p style="margin:0 0 6px;font-size:13px;color:#64748b">حضور — نظام حضور المحاضرات</p>
    <h2 style="margin:0 0 12px;font-size:19px;color:#b91c1c">تنبيه غياب</h2>
    <p style="margin:0 0 6px;font-size:14px;color:#1e293b">أهلًا ${escapeHtml(name)},</p>
    <p style="margin:0 0 14px;font-size:14px;color:#1e293b">عدد غيابك في مادة <b>${escapeHtml(lecture)}</b> بقى
      <b style="color:#b91c1c">${escapeHtml(absent)}</b>، والحد المسموح ${escapeHtml(threshold)} غياب.</p>
    <p style="margin:0 0 14px;font-size:13px;color:#475569">راجع شئون الطلاب قبل ما توصل للحرمان.</p>
    ${url ? `<a href="${escapeHtml(url)}" style="display:inline-block;background:#0d7a6f;color:#fff;text-decoration:none;padding:10px 18px;border-radius:10px;font-size:14px">فتح حسابي</a>` : ''}
  </div>
</div>`;
  return { subject, text, html };
}

/** الملخص الأسبوعي: حضور الطالب في كل مواده خلال الأسبوع اللي فات */
function weeklyEmail({ name, weekLabel, rows, threshold, url }) {
  const subject = `ملخص حضورك الأسبوعي — ${weekLabel}`;
  const lines = rows.map((r) => `- ${r.code} ${r.name}: حضور ${r.present} من ${r.sessions}`
    + (r.absent ? ` (غياب ${r.absent})` : ' (كامل)'));
  const text = [
    `أهلًا ${name},`,
    '',
    `ملخص حضورك في الأسبوع ${weekLabel}:`,
    ...lines,
    '',
    `حد الغياب المسموح ${threshold} غياب في المادة.`,
    url ? 'تفاصيل حسابك: ' + url : '',
    '',
    'حضور — نظام حضور المحاضرات بالـ QR'
  ].filter((l) => l !== null).join('\n');
  const html = `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#eef2f7;padding:24px">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;padding:26px;border:1px solid #e2e8f0">
    <p style="margin:0 0 6px;font-size:13px;color:#64748b">حضور — نظام حضور المحاضرات</p>
    <h2 style="margin:0 0 4px;font-size:19px;color:#0b1220">ملخص حضورك الأسبوعي</h2>
    <p style="margin:0 0 16px;font-size:12.5px;color:#64748b">${escapeHtml(weekLabel)}</p>
    <p style="margin:0 0 10px;font-size:14px;color:#1e293b">أهلًا ${escapeHtml(name)},</p>
    <table style="width:100%;border-collapse:collapse;font-size:13px;color:#1e293b">
      <thead><tr style="background:#f1f5f9;text-align:right">
        <th style="padding:8px;border:1px solid #e2e8f0">المادة</th>
        <th style="padding:8px;border:1px solid #e2e8f0">حضور</th>
        <th style="padding:8px;border:1px solid #e2e8f0">غياب</th></tr></thead>
      <tbody>${rows.map((r) => `<tr>
        <td style="padding:8px;border:1px solid #e2e8f0">${escapeHtml(r.code)} — ${escapeHtml(r.name)}</td>
        <td style="padding:8px;border:1px solid #e2e8f0">${escapeHtml(r.present)} من ${escapeHtml(r.sessions)}</td>
        <td style="padding:8px;border:1px solid #e2e8f0;${r.absent ? 'color:#b91c1c;font-weight:700' : ''}">${escapeHtml(r.absent)}</td>
      </tr>`).join('')}</tbody>
    </table>
    <p style="margin:14px 0 0;font-size:12.5px;color:#64748b">حد الغياب المسموح ${escapeHtml(threshold)} غياب في المادة.</p>
    ${url ? `<a href="${escapeHtml(url)}" style="display:inline-block;margin-top:14px;background:#0d7a6f;color:#fff;text-decoration:none;padding:10px 18px;border-radius:10px;font-size:14px">فتح حسابي</a>` : ''}
  </div>
</div>`;
  return { subject, text, html };
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { sendMail, verificationEmail, warningEmail, weeklyEmail, verify, mode: () => config.mail.mode };
