// Retry wiring for the offline page, external so the page runs without 'unsafe-inline'.
document.getElementById('retry').addEventListener('click', function () { location.reload(); });
addEventListener('online', function () { location.reload(); });
