const query = new URLSearchParams(location.search);
// Kod nie zostaje w pasku adresu ani w historii przeglądarki.
history.replaceState(null, '', location.pathname);

const byId = (id) => document.getElementById(id);
const code = query.get('code');
const state = query.get('state');

if (query.has('error')) {
  byId('title').textContent = 'Nie udało się';
  byId('message').textContent = 'Logowanie zostało przerwane. Wróć na Discorda i wpisz /weryfikacja jeszcze raz.';
} else if (code && state) {
  byId('message').textContent = 'Skopiuj kod i wróć na Discorda. Działa 5 minut.';
  byId('code').value = `${code}.${state}`;
  byId('result').hidden = false;
  byId('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(byId('code').value);
      byId('status').textContent = 'Skopiowano.';
    } catch {
      byId('code').select();
      byId('status').textContent = 'Kod jest zaznaczony. Skopiuj go ręcznie.';
    }
  });
}
