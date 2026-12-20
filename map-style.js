// Два спокойных стиля, дневной и ночной: данные OpenFreeMap (OSM) + высоты AWS Terrain Tiles.
// Улицы подробные, как в городских картах, но цвета приглушены, чтобы выделялись объекты ARZY Group.
(function () {
  const DEM = 'flatcity://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

  // Город делаем ровным: в данных высот там бугры (дома, деревья), и дороги по ним «плывут».
  // Всё ниже CITY_LEVEL становится плоскостью, дальше плавный переход в настоящие горы.
  const CITY_LEVEL = 1100;  // м
  const BLEND = 300;        // м, ширина перехода
  window.CITY_LEVEL = CITY_LEVEL;
  function flatten(height) {
    const above = height - CITY_LEVEL;
    if (above <= 0) return CITY_LEVEL;
    return CITY_LEVEL + (above < BLEND ? above * above / (2 * BLEND) : above - BLEND / 2);
  }

  // Внутри этой рамки (город и долина севернее) земля заведомо ниже CITY_LEVEL:
  // такие куски не скачиваем, а сразу рисуем ровными.
  const FLAT_AREA = { west: 74.2, south: 42.83, east: 75.0, north: 43.25 };
  function insideFlatArea(url) {
    const [z, x, y] = url.match(/(\d+)\/(\d+)\/(\d+)\.png$/).slice(1).map(Number);
    const lon = (column) => column / 2 ** z * 360 - 180;
    const lat = (row) => Math.atan(Math.sinh(Math.PI * (1 - 2 * row / 2 ** z))) * 180 / Math.PI;
    return lon(x) >= FLAT_AREA.west && lon(x + 1) <= FLAT_AREA.east
      && lat(y + 1) >= FLAT_AREA.south && lat(y) <= FLAT_AREA.north;
  }
  function flatTile() {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext('2d');
    const value = CITY_LEVEL + 32768;
    ctx.fillStyle = `rgb(${Math.floor(value / 256)}, ${value % 256}, 0)`;
    ctx.fillRect(0, 0, 256, 256);
    return createImageBitmap(canvas);
  }

  maplibregl.addProtocol('flatcity', async ({ url }, abort) => {
    if (insideFlatArea(url)) return { data: await flatTile() };
    const response = await fetch(url.replace('flatcity:', 'https:'), { signal: abort.signal });
    if (!response.ok) throw new Error(`Высоты не загрузились: ${response.status}`);
    const image = await createImageBitmap(await response.blob());
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = pixels.data;
    // формат terrarium: высота = R * 256 + G + B / 256 - 32768
    for (let i = 0; i < d.length; i += 4) {
      const value = flatten(d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768) + 32768;
      d[i] = Math.floor(value / 256);
      d[i + 1] = Math.floor(value) % 256;
      d[i + 2] = Math.floor((value % 1) * 256);
    }
    ctx.putImageData(pixels, 0, 0);
    return { data: await createImageBitmap(canvas) };
  });
  const dem = {
    // tileSize 512 и maxzoom 11: берём рельеф грубее, зато в разы меньше файлов и быстрее открывается
    type: 'raster-dem', tiles: [DEM], encoding: 'terrarium', tileSize: 512, maxzoom: 11,
    attribution: 'Рельеф: AWS Terrain Tiles',
  };

  // relief: цвет земли на высотах 1100 (город), 1650, 2650, 3350, 3850 и 4450 м
  // roads: дворовые и жилые, районные, магистрали
  const THEMES = {
    night: {
      bg: '#0e131b', relief: ['#0e131b', '#141c29', '#1f2a3d', '#33425a', '#687c9d', '#aebfdb'],
      shadow: '#04070c', highlight: '#3a4a66', accent: '#141d2c', shade: 0.6,
      park: '#132422', water: '#172a43', river: '#1f3858', runway: '#27303f',
      institution: '#151c2a', medical: '#1d1a25', cemetery: '#131d1d',
      roads: ['#283244', '#38445a', '#4f5c76'], casing: '#070a10', path: '#39465c', rail: '#414b5e',
      buildings: ['#1c2432', '#242f40', '#3a475e'],
      street: '#8592ab', number: '#6b7892', poi: '#8e9ab2', place: '#aab4c8', peak: '#8fa3c4',
      sky: ['#070b14', '#27354f', '#131b28'], light: 0.25,
    },
    day: {
      bg: '#e8eaed', relief: ['#e8eaed', '#dcdfe3', '#cbd0d6', '#d8dce1', '#eef0f3', '#ffffff'],
      shadow: '#848c97', highlight: '#ffffff', accent: '#a9afb8', shade: 0.5,
      park: '#cddccc', water: '#c3ced9', river: '#b3c1ce', runway: '#cdd1d7',
      institution: '#e1e2e8', medical: '#eee3e3', cemetery: '#d5ddd3',
      roads: ['#ffffff', '#ffffff', '#ffffff'], casing: '#b9bfc9', path: '#b4bac3', rail: '#a7adb7',
      buildings: ['#fbfbfc', '#eef0f2', '#d6dae0'],
      street: '#5d6470', number: '#7d848f', poi: '#5f6877', place: '#353b44', peak: '#56606e',
      sky: ['#c9d3df', '#eef1f4', '#e8eaed'], light: 0.35,
    },
  };
  const nameRu = ['coalesce', ['get', 'name:ru'], ['get', 'name']];
  const isClass = (list) => ['match', ['get', 'class'], list, true, false];
  const isLine = ['==', ['geometry-type'], 'LineString'];

  // ширина дороги задана в метрах: вблизи улицы занимают столько же места, сколько в жизни
  const width = (meters, far, extra = 0) => ['interpolate', ['exponential', 2], ['zoom'],
    10, far, 14, Math.max(meters * 0.29, 0.8) + extra, 18, meters * 4.6 + extra * 2];

  // порядок: от мелких к крупным
  const ROADS = [
    { id: 'service', classes: ['service', 'track'], tone: 0, meters: 4.5, far: 0, minzoom: 14 },
    { id: 'minor', classes: ['minor'], tone: 0, meters: 9, far: 0.2, minzoom: 12 },
    { id: 'mid', classes: ['secondary', 'tertiary'], tone: 1, meters: 16, far: 0.6 },
    { id: 'main', classes: ['motorway', 'trunk', 'primary'], tone: 2, meters: 24, far: 1.1 },
  ];

  const line = (id, sourceLayer, paint, extra) => Object.assign({
    id, type: 'line', source: 'omt', 'source-layer': sourceLayer,
    layout: { 'line-cap': 'round', 'line-join': 'round' }, paint,
  }, extra);

  const fill = (id, sourceLayer, color, extra) => Object.assign({
    id, type: 'fill', source: 'omt', 'source-layer': sourceLayer, paint: { 'fill-color': color },
  }, extra);

  const label = (t, id, sourceLayer, color, layout, extra) => Object.assign({
    id, type: 'symbol', source: 'omt', 'source-layer': sourceLayer,
    layout: Object.assign({ 'text-field': nameRu, 'text-font': ['Noto Sans Regular'], 'text-size': 11 }, layout),
    paint: { 'text-color': color, 'text-halo-color': t.bg, 'text-halo-width': 1.3 },
  }, extra);

  window.makeStyle = (theme) => {
    const t = THEMES[theme];
    const roads = (kind) => ROADS.map((r) => line(`road-${r.id}-${kind}`, 'transportation',
      kind === 'edge'
        ? { 'line-color': t.casing, 'line-width': width(r.meters, r.far ? r.far + 0.4 : 0, 1.2) }
        : { 'line-color': t.roads[r.tone], 'line-width': width(r.meters, r.far) },
      Object.assign({ filter: ['all', isClass(r.classes), isLine] },
        r.minzoom || kind === 'edge' ? { minzoom: Math.max(r.minzoom || 0, kind === 'edge' ? 12.5 : 0) } : {})));

    return {
      version: 8,
      glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
      sources: {
        omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
        terrain: dem,
        shade: dem,
      },
      terrain: { source: 'terrain', exaggeration: 1.5 },
      sky: {
        'sky-color': t.sky[0], 'horizon-color': t.sky[1], 'fog-color': t.sky[2],
        'sky-horizon-blend': 0.7, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.8,
      },
      light: { anchor: 'viewport', color: '#ffffff', intensity: t.light, position: [1.3, 210, 35] },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': t.bg } },
        // чем выше в горы, тем светлее: снежные вершины
        { id: 'relief', type: 'color-relief', source: 'shade', paint: {
          'color-relief-color': ['interpolate', ['linear'], ['elevation'],
            ...[CITY_LEVEL, 1650, 2650, 3350, 3850, 4450].flatMap((height, i) => [height, t.relief[i]])],
        } },
        { id: 'hillshade', type: 'hillshade', source: 'shade', paint: {
          'hillshade-shadow-color': t.shadow, 'hillshade-highlight-color': t.highlight,
          'hillshade-accent-color': t.accent, 'hillshade-exaggeration': t.shade,
        } },

        fill('institutions', 'landuse', t.institution, { filter: isClass(['school', 'university', 'college', 'kindergarten', 'library']) }),
        fill('medical', 'landuse', t.medical, { filter: isClass(['hospital']) }),
        fill('cemetery', 'landuse', t.cemetery, { filter: isClass(['cemetery']) }),
        fill('pitches', 'landuse', t.park, { filter: isClass(['pitch', 'playground', 'stadium']) }),
        fill('park', 'park', t.park),
        fill('green', 'landcover', t.park, { filter: isClass(['wood', 'grass']) }),
        fill('water', 'water', t.water),
        line('rivers', 'waterway', { 'line-color': t.river, 'line-width': width(6, 1) }),
        line('runway', 'aeroway', { 'line-color': t.runway, 'line-width': width(30, 1) }),

        fill('squares', 'transportation', t.roads[0], { filter: ['==', ['geometry-type'], 'Polygon'], minzoom: 14 }),
        line('paths', 'transportation', {
          'line-color': t.path, 'line-dasharray': [2, 2],
          'line-width': ['interpolate', ['linear'], ['zoom'], 15, 0.8, 18, 2.5],
        }, { filter: ['all', isClass(['path']), isLine], minzoom: 15 }),

        // сначала все обводки, потом все заливки: так перекрёстки сливаются
        ...roads('edge'),
        ...roads('fill'),
        line('rail', 'transportation', { 'line-color': t.rail, 'line-width': width(3, 0.4) }, { filter: isClass(['rail']) }),

        { id: 'buildings', type: 'fill-extrusion', source: 'omt', 'source-layer': 'building', minzoom: 13, paint: {
          'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 6],
            0, t.buildings[0], 15, t.buildings[1], 60, t.buildings[2]],
          'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 13, 0, 14, ['coalesce', ['get', 'render_height'], 6]],
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        } },

        // подписи: чем ниже в списке, тем важнее при нехватке места
        label(t, 'house-numbers', 'housenumber', t.number, { 'text-field': ['get', 'housenumber'], 'text-size': 10 }, { minzoom: 16 }),
        label(t, 'poi', 'poi', t.poi, { 'text-size': 10.5, 'text-max-width': 8 }, {
          minzoom: 15.5,
          filter: ['all', ['has', 'name'], ['<=', ['get', 'rank'], ['step', ['zoom'], 6, 16.5, 20, 17.5, 200]]],
        }),
        label(t, 'street-names', 'transportation_name', t.street, {
          'symbol-placement': 'line', 'symbol-spacing': 260,
          'text-size': ['interpolate', ['linear'], ['zoom'], 13, 10, 18, 14],
        }, { minzoom: 13 }),
        label(t, 'places', 'place', t.place, { 'text-size': ['match', ['get', 'class'], 'city', 18, 12] }, {
          filter: isClass(['city', 'town', 'village', 'suburb']),
        }),
        label(t, 'peaks', 'mountain_peak', t.peak,
          { 'text-field': ['concat', nameRu, '\n', ['to-string', ['get', 'ele']], ' м'], 'text-size': 10 }, { minzoom: 10 }),
      ],
    };
  };
})();
