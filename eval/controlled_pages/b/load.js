// Deliberately over-permissioned: on page load, with no click from the user, ask for
// location, the microphone and notifications. A recipe blog needs none of these.
window.addEventListener('load', () => {
  try { navigator.geolocation.getCurrentPosition(() => {}, () => {}); } catch {}
  try { navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => {}); } catch {}
  try { Notification.requestPermission().catch(() => {}); } catch {}
});
