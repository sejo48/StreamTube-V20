const VISITOR_EMAIL = 'visitas-web@boxplaytv.com';
const GEO_CACHE_KEY = 'boxplay_geo_cache_v1';
const VISITOR_ID_KEY = 'boxplay_visitor_id_v1';
const SESSION_ID_KEY = 'boxplay_web_session_v1';
const LOCATION_FALLBACK = {
    countryName: 'Ubicación no disponible',
    countryCode: '',
    cityName: 'Ciudad no identificada',
    regionName: ''
};

function createId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID().replace(/-/g, '');
    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
}

function storedId(storageName, key) {
    try {
        const storage = window[storageName];
        let value = storage.getItem(key);
        if (!value) {
            value = createId();
            storage.setItem(key, value);
        }
        return value;
    } catch {
        return createId();
    }
}

function getCostaRicaDay(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Costa_Rica',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(date);
    const part = type => parts.find(item => item.type === type)?.value || '';
    return `${part('year')}-${part('month')}-${part('day')}`;
}

function detectDeviceType(userAgent = navigator.userAgent || '') {
    if (/SmartTV|Tizen|Web0S|WebOS|Android TV|GoogleTV|HbbTV|NetCast|Roku|BRAVIA|AppleTV|AFT[A-Z]/i.test(userAgent)) return 'Smart TV';
    if (/iPad|Tablet|PlayBook|Silk/i.test(userAgent)) return 'Tablet';
    if (/Android|iPhone|iPod|Mobile|IEMobile|Windows Phone/i.test(userAgent)) return 'Móvil';
    return 'Computadora';
}

function readGeoCache() {
    try {
        const cached = JSON.parse(localStorage.getItem(GEO_CACHE_KEY) || 'null');
        if (cached && Date.now() - Number(cached.savedAt) < 24 * 60 * 60 * 1000 && cached.location?.countryName) {
            return cached.location;
        }
    } catch { /* Un caché dañado no debe impedir la visita. */ }
    return null;
}

async function resolveLocation() {
    const cached = readGeoCache();
    if (cached) return cached;

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeout = controller ? setTimeout(() => controller.abort(), 5500) : null;
    try {
        const response = await fetch('https://free.freeipapi.com/api/v1/json/', {
            method: 'GET',
            headers: { Accept: 'application/json' },
            cache: 'no-store',
            ...(controller ? { signal: controller.signal } : {})
        });
        if (!response.ok) throw new Error('Servicio de ubicación no disponible: ' + response.status);
        const data = await response.json();
        const location = {
            countryName: String(data.countryName || LOCATION_FALLBACK.countryName).slice(0, 90),
            countryCode: String(data.countryCode || '').slice(0, 8),
            cityName: String(data.cityName || LOCATION_FALLBACK.cityName).slice(0, 90),
            regionName: String(data.regionName || '').slice(0, 90)
        };
        try { localStorage.setItem(GEO_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), location })); } catch {}
        return location;
    } catch (error) {
        console.info('[BOXPLAYTV analytics] No se pudo determinar la ubicación aproximada:', error?.message || error);
        return LOCATION_FALLBACK;
    } finally {
        if (timeout) clearTimeout(timeout);
    }
}

export function createWebAnalytics({ db, doc, setDoc }) {
    const visitorId = storedId('localStorage', VISITOR_ID_KEY);
    const sessionId = storedId('sessionStorage', SESSION_ID_KEY);
    const deviceType = detectDeviceType();
    const locationPromise = resolveLocation();
    let playback = {
        playerOpen: false,
        playbackStatus: 'browsing',
        movieTitle: '',
        movieId: '',
        contentType: ''
    };
    let timer = null;
    let started = false;
    let heartbeatPending = false;
    let lastVisitDay = '';

    const presenceRef = doc(db, 'presencia', 'web_' + sessionId);

    async function heartbeat() {
        if (!started || document.visibilityState === 'hidden' || heartbeatPending) return;
        heartbeatPending = true;
        try {
            const location = await locationPromise;
            const stamp = Date.now();
            const day = getCostaRicaDay(new Date(stamp));
            if (day !== lastVisitDay) {
                try {
                    await setDoc(doc(db, 'aperturas', `web_${visitorId}_${day}`), {
                        email: VISITOR_EMAIL,
                        deviceId: visitorId,
                        day,
                        openedAt: new Date(stamp).toISOString(),
                        eventType: 'web_visit',
                        visitorId,
                        countryName: location.countryName,
                        countryCode: location.countryCode,
                        cityName: location.cityName,
                        regionName: location.regionName,
                        deviceType,
                        source: 'web'
                    }, { merge: true });
                    lastVisitDay = day;
                } catch (error) {
                    console.warn('[BOXPLAYTV analytics] No se pudo guardar la visita:', error?.code || error?.message || error);
                }
            }

            try {
                await setDoc(presenceRef, {
                    email: VISITOR_EMAIL,
                    deviceId: sessionId,
                    lastSeenMs: stamp,
                    estado: 'online',
                    kind: 'web_visitor',
                    source: 'web',
                    countryName: location.countryName,
                    countryCode: location.countryCode,
                    cityName: location.cityName,
                    regionName: location.regionName,
                    deviceType,
                    pagePath: window.location.pathname || '/',
                    playerOpen: playback.playerOpen,
                    isPlaying: playback.playbackStatus === 'playing',
                    playbackStatus: playback.playbackStatus,
                    movieTitle: playback.movieTitle,
                    movieId: playback.movieId,
                    contentType: playback.contentType
                }, { merge: true });
            } catch (error) {
                console.warn('[BOXPLAYTV analytics] No se pudo actualizar la sesión web:', error?.code || error?.message || error);
            }
        } finally {
            heartbeatPending = false;
        }
    }

    function start() {
        if (started) return;
        started = true;
        heartbeat();
        timer = setInterval(heartbeat, 30000);
        document.addEventListener('visibilitychange', onVisibilityChange);
        window.addEventListener('pagehide', onPageHide);
        window.addEventListener('pageshow', onPageShow);
    }

    function onPageShow() {
        if (!started || timer) return;
        heartbeat();
        timer = setInterval(heartbeat, 30000);
    }

    function onVisibilityChange() {
        if (document.visibilityState === 'visible') heartbeat();
    }

    function onPageHide() {
        if (timer) clearInterval(timer);
        timer = null;
        const stamp = Date.now() - 120000;
        setDoc(presenceRef, {
            lastSeenMs: stamp,
            estado: 'offline',
            playerOpen: false,
            isPlaying: false,
            playbackStatus: 'offline'
        }, { merge: true }).catch(() => {});
    }

    function setPlayback(item) {
        if (!item) {
            playback = { playerOpen: false, playbackStatus: 'browsing', movieTitle: '', movieId: '', contentType: '' };
        } else {
            const title = String(item.title || item.titulo || item.name || 'Contenido sin título').slice(0, 180);
            const episodeTitle = String(item.episodeTitle || '').trim().slice(0, 120);
            playback = {
                playerOpen: true,
                playbackStatus: 'player_open',
                movieTitle: episodeTitle ? title + ' · ' + episodeTitle : title,
                movieId: String(item.id || item.title || title).slice(0, 180),
                contentType: String(item.type || 'contenido').slice(0, 40)
            };
        }
        heartbeat();
    }

    function setPlaybackStatus(status) {
        const allowed = ['playing', 'paused', 'ended', 'player_open'];
        if (!allowed.includes(status)) return;
        playback.playbackStatus = status;
        if (status === 'ended') playback.playerOpen = false;
        heartbeat();
    }

    return { start, setPlayback, setPlaybackStatus };
}
