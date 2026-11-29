// Service worker: powiadomienia (lokalne i push z serwera) oraz instalacja aplikacji (PWA)
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',()=>{});
self.addEventListener('push',e=>{
  let d={};
  try{d=e.data?e.data.json():{}}catch(_){}
  e.waitUntil(self.registration.showNotification(d.title||'💧 Czas na wodę',{
    body:d.body||'Wypij szklankę wody i dodaj ją w aplikacji.',
    icon:'icon-192.png',badge:'icon-192.png',tag:'woda',renotify:true,vibrate:[100,50,100],
    data:{url:d.url||'./'}
  }));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const u=(e.notification.data&&e.notification.data.url)||'./';
  e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(l=>{
    for(const c of l){if('focus' in c)return c.focus()}
    return clients.openWindow(u);
  }));
});
