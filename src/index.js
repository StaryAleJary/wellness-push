import { buildPushPayload } from '@block65/webcrypto-web-push';

function getPolishTime() {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Warsaw',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const parts = Object.fromEntries(
    formatter.formatToParts(now).map((p) => [p.type, p.value])
  );

  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: parseInt(parts.hour, 10),
    minute: parseInt(parts.minute, 10),
  };
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

export default {
  async fetch(request, env) {
    const origin = env.ALLOWED_ORIGIN || '*';
    const headers = corsHeaders(origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/api/sync') {
      try {
        const body = await request.json();
        const { subscription, settings, progress } = body;

        if (!subscription?.endpoint) {
          return new Response(JSON.stringify({ error: 'Brak endpointu' }), {
            status: 400,
            headers: { ...headers, 'Content-Type': 'application/json' },
          });
        }

        const encoder = new TextEncoder();
        const hashBuffer = await crypto.subtle.digest('SHA-256', encoder.encode(subscription.endpoint));
        const userId = Array.from(new Uint8Array(hashBuffer))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');

        const existingRaw = await env.WELLNESS_KV.get(`sub:${userId}`);
        const existing = existingRaw ? JSON.parse(existingRaw) : {};
        const plTime = getPolishTime();

        const record = {
          subscription,
          settings: {
            enabled: true,
            startHour: 8,
            endHour: 21,
            intervalHours: 2,
            waterGoalMl: 2000,
            ...existing.settings,
            ...settings,
          },
          progress: {
            date: plTime.date,
            waterMl: 0,
            weightLogged: false,
            glucoseLogged: false,
            ...existing.progress,
            ...progress,
          },
          lastNotifiedDate: existing.lastNotifiedDate || '',
          lastNotifiedHour: existing.lastNotifiedHour ?? -1,
        };

        await env.WELLNESS_KV.put(`sub:${userId}`, JSON.stringify(record));

        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { ...headers, 'Content-Type': 'application/json' },
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), {
          status: 500,
          headers: { ...headers, 'Content-Type': 'application/json' },
        });
      }
    }

    if (request.method === 'POST' && url.pathname === '/api/unsubscribe') {
      const { endpoint } = await request.json();
      if (endpoint) {
        const hashBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
        const userId = Array.from(new Uint8Array(hashBuffer))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
        await env.WELLNESS_KV.delete(`sub:${userId}`);
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { ...headers, 'Content-Type': 'application/json' },
      });
    }

    return new Response('Wellness Push Worker działa', { status: 200, headers });
  },

  async scheduled(event, env, ctx) {
    const pl = getPolishTime();
    const vapid = {
      subject: env.VAPID_SUBJECT,
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY,
    };

    const list = await env.WELLNESS_KV.list({ prefix: 'sub:' });

    for (const key of list.keys) {
      const raw = await env.WELLNESS_KV.get(key.name);
      if (!raw) continue;

      const user = JSON.parse(raw);
      const { subscription, settings, progress } = user;

      if (!settings?.enabled) continue;
      if (pl.hour < settings.startHour || pl.hour > settings.endHour) continue;
      if (pl.minute >= 15) continue;
      if (user.lastNotifiedDate === pl.date && user.lastNotifiedHour === pl.hour) continue;

      const currentWater = progress?.date === pl.date ? (progress.waterMl || 0) : 0;
      const goal = settings.waterGoalMl || 2000;

      const hoursSinceStart = pl.hour - settings.startHour;
      if (hoursSinceStart < 0 || hoursSinceStart % (settings.intervalHours || 2) !== 0) continue;
      if (currentWater >= goal) continue;

      const remaining = Math.max(0, goal - currentWater);
      const notificationData = JSON.stringify({
        title: '💧 Czas na szklankę wody!',
        body: `Wypito dziś ${currentWater} / ${goal} ml. Zostało jeszcze ${remaining} ml do celu.`,
        url: './',
      });

      try {
        const payload = await buildPushPayload(
          { data: notificationData, options: { ttl: 3600 } },
          subscription,
          vapid
        );

        const res = await fetch(subscription.endpoint, payload);

        if (res.status === 404 || res.status === 410) {
          await env.WELLNESS_KV.delete(key.name);
          continue;
        }

        if (res.ok) {
          user.lastNotifiedDate = pl.date;
          user.lastNotifiedHour = pl.hour;
          await env.WELLNESS_KV.put(key.name, JSON.stringify(user));
        }
      } catch (e) {
        console.error('Błąd wysyłki push:', e);
      }
    }
  },
};

