'use strict';
// GitHub Pages cannot send X-Frame-Options, so refuse to run inside a frame.
if (window.top !== window.self) { document.documentElement.innerHTML = ''; throw new Error('framed'); }

const TOKEN = 'infdupe_token';
const api = (query, options = {}) => {
    const token = sessionStorage.getItem(TOKEN);
    const headers = Object.assign({}, options.headers, token ? { Authorization: 'Bearer ' + token } : {});
    return fetch(window.API_URL.replace(/\/$/, '') + '/' + query, Object.assign({ cache: 'no-store' }, options, { headers }));
};
function signOut() {
    sessionStorage.removeItem(TOKEN);
    location.replace(location.pathname);
}

async function showNotices() {
    const texts = [];
    try {
        const h = await (await api('?api=health')).json();
        if (!h.database) texts.push('Setup warning: the D1 database is not ready. Run the migrations.');
        if (!h.password_configured) texts.push('Setup warning: DASHBOARD_PASSWORD_HASH is not set on the Worker.');
        if (!h.api_key_configured) texts.push('Setup warning: API_KEY is missing or shorter than 32 characters. Plugin uploads will be rejected.');
    } catch (e) {
        texts.push('Cannot reach the API. Check API_URL and ALLOWED_ORIGINS.');
    }
    document.querySelectorAll('.setup-notices').forEach((box) => box.replaceChildren(...texts.map((t) => {
        const d = document.createElement('div');
        d.className = 'notice';
        d.textContent = t;
        return d;
    })));
}

function showLogin() {
    document.title = 'InfDupe Analytics — Login';
    document.getElementById('login-view').hidden = false;
    const input = document.getElementById('password');
    const error = document.getElementById('login-error');
    input.focus();
    document.getElementById('login-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        error.hidden = true;
        let message = 'Cannot reach the server.';
        try {
            const res = await api('?api=login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: input.value })
            });
            if (res.ok) {
                sessionStorage.setItem(TOKEN, (await res.json()).token);
                location.replace(location.pathname);
                return;
            }
            message = res.status === 401 ? 'Invalid password.'
                : res.status === 429 ? 'Too many attempts. Wait 15 minutes.' : 'Server error ' + res.status + '.';
        } catch (e) { /* message already set */ }
        error.textContent = message;
        error.hidden = false;
    });
}

function startDashboard() {
    document.title = 'InfDupe Analytics — Dashboard';
    document.getElementById('dash-view').hidden = false;
    (() => {

            const statusEl = document.getElementById('status');
            const emptyEl = document.getElementById('empty');
            const filterButtons = Array.from(document.querySelectorAll('.filter'));
            let currentRange = '1h';
            let controller = null;

            const chartDefs = {
                players: {
                    label: 'Players online',
                    color: '#ff7a00',
                    fill: 'rgba(255, 122, 0, .09)',
                    decimals: 0,
                    unit: 'players',
                    y: { beginAtZero: true, ticks: { precision: 0 } }
                },
                tps: {
                    label: 'TPS (1m)',
                    color: '#ffb347',
                    fill: 'rgba(255, 179, 71, .08)',
                    decimals: 2,
                    unit: 'TPS',
                    y: { suggestedMin: 0, suggestedMax: 20 }
                },
                mspt: {
                    label: 'MSPT',
                    color: '#ff5c5c',
                    fill: 'rgba(255, 92, 92, .08)',
                    decimals: 2,
                    unit: 'ms',
                    y: { beginAtZero: true }
                },
                ram: {
                    label: 'RAM used',
                    color: '#ffa600',
                    fill: 'rgba(255, 166, 0, .08)',
                    decimals: 1,
                    unit: 'MB',
                    y: { beginAtZero: true }
                },
                ping: {
                    label: 'Average ping',
                    color: '#ffd166',
                    fill: 'rgba(255, 209, 102, .08)',
                    decimals: 1,
                    unit: 'ms',
                    y: { beginAtZero: true }
                }
            };

            const hasChartJs = typeof Chart !== 'undefined';
            const charts = {};

            function baseOptions(def) {
                const yOptions = def.y || {};
                const yTicks = Object.assign({}, yOptions.ticks || {});

                return {
                    responsive: true,
                    maintainAspectRatio: false,
                    animation: false,
                    interaction: { mode: 'index', intersect: false },
                    plugins: {
                        legend: { display: false },
                        tooltip: {
                            backgroundColor: '#111111',
                            borderColor: '#333333',
                            borderWidth: 1,
                            titleColor: '#ffffff',
                            bodyColor: '#dddddd',
                            padding: 10,
                            displayColors: false,
                            callbacks: {
                                title: (items) => {
                                    if (!items.length) return '';
                                    const item = items[0];
                                    const timestamps = item.chart && item.chart.$timestamps ? item.chart.$timestamps : [];
                                    const iso = timestamps[item.dataIndex];
                                    const date = iso ? new Date(iso) : null;

                                    if (date && !Number.isNaN(date.getTime())) {
                                        return date.toLocaleString([], {
                                            year: 'numeric',
                                            month: 'short',
                                            day: 'numeric',
                                            hour: '2-digit',
                                            minute: '2-digit'
                                        });
                                    }
                                    return item.label || '';
                                },
                                label: (context) => {
                                    const value = context.parsed.y;
                                    if (value === null || value === undefined || Number.isNaN(Number(value))) {
                                        return def.label + ': –';
                                    }
                                    return def.label + ': ' + Number(value).toLocaleString(undefined, {
                                        minimumFractionDigits: 0,
                                        maximumFractionDigits: def.decimals
                                    }) + (def.unit ? ' ' + def.unit : '');
                                }
                            }
                        }
                    },
                    scales: {
                        x: {
                            ticks: {
                                color: '#777777',
                                maxTicksLimit: 8,
                                maxRotation: 0,
                                autoSkip: true,
                                font: { size: 10 }
                            },
                            grid: { color: 'rgba(255,255,255,.05)' },
                            border: { display: false }
                        },
                        y: Object.assign({}, yOptions, {
                            ticks: Object.assign({ color: '#777777', font: { size: 10 } }, yTicks),
                            grid: { color: 'rgba(255,255,255,.05)' },
                            border: { display: false }
                        })
                    }
                };
            }

            function makeChart(key, def) {
                const canvas = document.getElementById('chart-' + key);
                if (!canvas || !hasChartJs) return null;

                try {
                    const chart = new Chart(canvas.getContext('2d'), {
                        type: 'line',
                        data: {
                            labels: [],
                            datasets: [{
                                label: def.label,
                                data: [],
                                borderColor: def.color,
                                backgroundColor: def.fill,
                                fill: true,
                                tension: 0.25,
                                pointRadius: 0,
                                pointHoverRadius: 3,
                                borderWidth: 2
                            }]
                        },
                        options: baseOptions(def)
                    });
                    chart.$timestamps = [];
                    return chart;
                } catch (error) {
                    return null;
                }
            }

            if (!hasChartJs) {
                document.querySelectorAll('.chart-wrap').forEach((wrap) => {
                    wrap.innerHTML = '<div class="chart-missing">Chart.js could not load (CDN blocked). Summary cards still update.</div>';
                });
            } else {
                Object.keys(chartDefs).forEach((key) => {
                    charts[key] = makeChart(key, chartDefs[key]);
                });
            }

            function fmt(value, decimals) {
                if (value === null || value === undefined || !Number.isFinite(Number(value))) {
                    return '–';
                }
                return Number(value).toLocaleString(undefined, {
                    minimumFractionDigits: decimals,
                    maximumFractionDigits: decimals
                });
            }

            function labelFor(iso, range, showYear) {
                const date = new Date(iso);
                if (Number.isNaN(date.getTime())) return '';

                if (range === '1h' || range === '24h') {
                    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                }

                const options = { month: 'short', day: 'numeric' };
                if (showYear) options.year = 'numeric';
                return date.toLocaleDateString([], options);
            }

            function setSeries(key, labels, values, timestamps) {
                const chart = charts[key];
                if (!chart) return;

                chart.data.labels = labels;
                chart.data.datasets[0].data = values;
                chart.$timestamps = timestamps;
                chart.update('none');
            }

            function numeric(value) {
                const number = Number(value);
                return Number.isFinite(number) ? number : null;
            }

            function render(data) {
                const summary = data.summary || {};
                const series = Array.isArray(data.series) ? data.series : [];
                const hasData = series.length > 0;

                emptyEl.hidden = hasData;

                const metrics = [
                    ['players', 'players', 0],
                    ['tps', 'tps', 2],
                    ['mspt', 'mspt', 1],
                    ['ram', 'ram', 0],
                    ['ping', 'ping', 0]
                ];

                metrics.forEach(([domKey, summaryKey, decimals]) => {
                    const block = summary[summaryKey] || {};
                    const avgEl = document.getElementById('avg-' + domKey);
                    const minEl = document.getElementById('min-' + domKey);
                    const maxEl = document.getElementById('max-' + domKey);

                    avgEl.textContent = fmt(block.avg, decimals);
                    minEl.textContent = fmt(block.min, decimals);
                    maxEl.textContent = fmt(block.max, decimals);

                    avgEl.title = block.avg === null || block.avg === undefined ? '' : String(block.avg);
                    minEl.title = block.min === null || block.min === undefined ? '' : String(block.min);
                    maxEl.title = block.max === null || block.max === undefined ? '' : String(block.max);
                });

                const timestamps = series.map((point) => point.t);
                const firstMs = timestamps.length ? new Date(timestamps[0]).getTime() : NaN;
                const lastMs = timestamps.length ? new Date(timestamps[timestamps.length - 1]).getTime() : NaN;
                const showYear = data.range === 'all'
                    && Number.isFinite(firstMs)
                    && Number.isFinite(lastMs)
                    && (lastMs - firstMs) > 300 * 86400000;

                const labels = timestamps.map((iso) => labelFor(iso, data.range, showYear));

                setSeries('players', labels, series.map((p) => numeric(p.players)), timestamps);
                setSeries('tps', labels, series.map((p) => numeric(p.tps_1m)), timestamps);
                setSeries('mspt', labels, series.map((p) => numeric(p.mspt)), timestamps);
                setSeries('ram', labels, series.map((p) => numeric(p.ram_used_mb)), timestamps);
                setSeries('ping', labels, series.map((p) => numeric(p.avg_ping)), timestamps);
            }

            async function load() {
                if (controller) {
                    controller.abort();
                }

                const activeController = new AbortController();
                controller = activeController;
                const requestedRange = currentRange;

                statusEl.textContent = 'Refreshing…';
                statusEl.title = '';

                try {
                    const response = await api(
                        '?api=stats&range=' + encodeURIComponent(requestedRange) + '&server=' + encodeURIComponent(window.infServer || ''),
                        {
                            signal: activeController.signal,
                            headers: { 'Accept': 'application/json' }
                        }
                    );

                    if (response.status === 401) {
                        signOut();
                        return;
                    }

                    if (!response.ok) {
                        throw new Error('HTTP ' + response.status);
                    }

                    const data = await response.json();

                    if (requestedRange !== currentRange) {
                        return;
                    }

                    render(data);
                    statusEl.textContent = 'Updated ' + new Date().toLocaleTimeString();
                } catch (error) {
                    if (error && error.name === 'AbortError') {
                        return;
                    }
                    statusEl.textContent = 'Refresh failed — retrying';
                    statusEl.title = error && error.message ? error.message : '';
                } finally {
                    if (controller === activeController) {
                        controller = null;
                    }
                }
            }

            filterButtons.forEach((button) => {
                button.addEventListener('click', () => {
                    const nextRange = button.dataset.range || '1h';
                    currentRange = nextRange;

                    filterButtons.forEach((candidate) => {
                        const active = candidate === button;
                        candidate.classList.toggle('active', active);
                        candidate.setAttribute('aria-pressed', active ? 'true' : 'false');
                    });

                    load();
                });
            });

            document.addEventListener('visibilitychange', () => {
                if (!document.hidden) {
                    load();
                }
            });

            load();
            setInterval(() => {
                if (!document.hidden) {
                    load();
                }
            }, 30000);
        })();
    (() => {
        const $ = (id) => document.getElementById(id);
        const set = (id, v) => { $(id).textContent = v; };
        // CSV links cannot send the login token, so fetch the pages and save them as one file.
        let exporting = false;
        $('export').addEventListener('click', async (event) => {
            event.preventDefault();
            if (exporting) return;
            exporting = true;
            const button = $('export');
            try {
                const range = document.querySelector('.filter.active').dataset.range;
                const base = '?api=export&range=' + range + '&server=' + encodeURIComponent(window.infServer || '');
                const parts = [];
                let cursor = null;
                do {
                    button.textContent = 'Preparing CSV…';
                    const res = await api(base + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
                    if (res.status === 401) { signOut(); return; }
                    if (!res.ok) throw new Error();
                    parts.push(await res.text());
                    cursor = res.headers.get('X-Next-Cursor');
                } while (cursor);
                const a = document.createElement('a');
                a.href = URL.createObjectURL(new Blob(parts, { type: 'text/csv' }));
                a.download = 'infdupe-metrics.csv';
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 1000);
                button.textContent = 'Download CSV';
            } catch (e) {
                button.textContent = 'Export failed, try again';
            } finally {
                exporting = false;
            }
        });
        const note = (box, text, cls) => {
            const d = document.createElement('div');
            d.className = cls;
            d.textContent = text;
            box.appendChild(d);
        };
        async function live() {
            try {
                const res = await api('?api=live&server=' + encodeURIComponent(window.infServer || ''));
                if (res.status === 401) { signOut(); return; }
                if (!res.ok) throw new Error();
                const d = await res.json();
                if (!d.last) { set('now-status', 'No data'); return; }
                const first = !window.infServer;
                window.infServer = d.server;
                $('server').replaceChildren(...d.servers.map((s) => new Option(s, s, false, s === d.server)));
                const l = d.last, on = d.age <= 180;
                const ram = l.ram_max_mb > 0 ? Math.round(l.ram_used_mb / l.ram_max_mb * 100) : 0;
                set('now-players', on ? l.players_online : '–');
                set('now-status', on ? 'Online' : 'Offline');
                set('now-tps', on ? Number(l.tps_1m).toFixed(1) : '–');
                set('now-mspt', on ? Number(l.mspt).toFixed(1) + ' ms' : '–');
                set('now-ram', on ? ram + '%' : '–');
                set('now-ping', on ? Math.round(l.avg_ping) + ' ms' : '–');
                set('peak-today', d.peak_today);
                set('peak-all', d.peak_all);
                set('uptime', d.uptime_24h + '%');
                document.title = (on ? '(' + l.players_online + ') ' : '(offline) ') + 'InfDupe Analytics';

                const alerts = $('alerts');
                alerts.replaceChildren();
                if (!on) note(alerts, 'No sample for ' + Math.round(d.age / 60) + ' min. The server or plugin may be down.', 'error');
                else {
                    if (l.tps_1m < 18) note(alerts, 'Low TPS: the server is lagging.', 'error');
                    if (l.mspt > 50) note(alerts, 'MSPT is over 50 ms.', 'error');
                    if (ram > 90) note(alerts, 'RAM is over 90%.', 'notice');
                    if (l.avg_ping > 200) note(alerts, 'Average ping is over 200 ms.', 'notice');
                }

                const byHour = Array(24).fill(0);
                const shift = Math.round(-new Date().getTimezoneOffset() / 60);
                d.hours_utc.forEach((h) => { byHour[(h.h + shift + 24) % 24] = Number(h.p); });
                const max = Math.max(1, ...byHour);
                $('hours').replaceChildren(...byHour.map((v, i) => {
                    const bar = document.createElement('i');
                    bar.style.height = (v / max * 100) + '%';
                    bar.title = i + ':00, ' + v + ' players';
                    return bar;
                }));

                const out = $('outages');
                out.replaceChildren();
                d.outages.forEach((o) => note(out, new Date(o.from).toLocaleString() + ', ' + o.minutes + ' min' + (o.ongoing ? ' (ongoing)' : ''), 'stat-range'));
                if (!d.outages.length) note(out, 'No downtime recorded.', 'stat-range');
                if (first) document.querySelector('.filter.active').click();
            } catch (e) {
                set('now-status', 'Retrying');
            }
        }
        $('server').addEventListener('change', (e) => {
            window.infServer = e.target.value;
            live();
            document.querySelector('.filter.active').click();
        });
        live();
        setInterval(() => { if (!document.hidden) live(); }, 10000);
    })();
}

(async () => {
    if (new URLSearchParams(location.search).has('logout')) {
        try { await api('?api=logout', { method: 'POST' }); } catch (e) { /* token is dropped anyway */ }
        signOut();
        return;
    }
    showNotices();
    if (sessionStorage.getItem(TOKEN)) startDashboard(); else showLogin();
})();
