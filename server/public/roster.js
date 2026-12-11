/* استيراد كشف الكلية: قراءة الملف في المتصفح وتحويله base64 قبل الإرسال */
(function () {
  'use strict';
  const form = document.getElementById('roster-form');
  if (!form) return;
  const fileInput = document.getElementById('roster-file');
  const hidden = document.getElementById('roster-b64');
  const nameInput = document.getElementById('roster-name');
  const MAX = 8 * 1024 * 1024;
  let ready = false;

  function readFile(file, done) {
    if (file.size > MAX) {
      alert('الملف أكبر من ٨ ميجا. صدّره CSV أو قسّمه على ملفات أصغر.');
      return;
    }
    const fr = new FileReader();
    fr.onload = function () {
      const s = String(fr.result || '');
      hidden.value = s.slice(s.indexOf(',') + 1);
      nameInput.value = file.name;
      ready = true;
      done();
    };
    fr.onerror = function () { alert('تعذّر قراءة الملف.'); };
    fr.readAsDataURL(file);
  }

  fileInput.addEventListener('change', function () {
    ready = false;
    const f = fileInput.files && fileInput.files[0];
    if (f) readFile(f, function () {});
  });

  form.addEventListener('submit', function (e) {
    const f = fileInput.files && fileInput.files[0];
    if (!f || ready) return;
    e.preventDefault();
    readFile(f, function () { form.submit(); });
  });
})();
