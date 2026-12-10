/** The objects that could not be measured, each with the reason its run gave. The section is there only when there are some. */
function renderFailed() {
  var section = document.getElementById('s-failed');
  if (!section) return;
  section.classList.toggle('d-none', !report.failed.length);
  setHtml('failed-body', report.failed.map(function(f) {
    return '<tr><td class="text-nowrap">' + escHtml(f.object_id) + '</td><td>' + escHtml(f.error) + '</td></tr>';
  }).join(''));
}

registerSection({ id: 'failed', order: 7, render: renderFailed });
