// The only script on page A: first-party, no permission calls.
const words = document.querySelector('main').innerText.split(/\s+/).length;
document.getElementById('reading-time').textContent = `About ${Math.max(1, Math.round(words / 200))} minute read.`;
