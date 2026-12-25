(function () {
  'use strict';

  /* Sync --banner-h to #banner's actual rendered height & drive smooth scroll-based opacity fade */
  (function syncBannerHeightAndScrollFade() {
    const banner = document.getElementById('banner');
    if (!banner) return;
    let rafId = 0;

    function updateScrollFade() {
      rafId = 0;
      const h = banner.offsetHeight || 400;
      const y = Math.max(
        window.scrollY || 0,
        document.documentElement.scrollTop || 0,
        document.body ? document.body.scrollTop : 0,
        Math.max(0, -banner.getBoundingClientRect().top)
      );
      const fadeDist = Math.max(160, h * 0.48);
      const p = Math.min(1, Math.max(0, y / fadeDist));
      const eased = p * p * (3 - 2 * p); // smoothstep
      const factor = 1 - eased * 0.90;   // 1.00 at top -> 0.10 when scrolled down
      document.documentElement.style.setProperty('--banner-scroll-fade', factor.toFixed(3));
    }

    function updateHeight() {
      const h = banner.offsetHeight;
      if (h > 0) {
        document.documentElement.style.setProperty('--banner-h', h + 'px');
      }
      updateScrollFade();
    }

    function onScroll() {
      if (!rafId) rafId = requestAnimationFrame(updateScrollFade);
    }

    updateHeight();
    window.addEventListener('resize', updateHeight, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    if (document.body) {
      document.body.addEventListener('scroll', onScroll, { passive: true });
    }
    document.addEventListener('scroll', onScroll, { passive: true, capture: true });
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(updateHeight).observe(banner);
    }
  })();

  /* ------------------------------------------------------------------------
     0. Procedural Volumetric Underwater God Rays & Caustics WebGL Shader
        - Zero FBO extensions required (100% WebGL1/WebGL2 compatible)
        - Wave-refracted organic splitting/merging light shafts + surface caustics
        - Rich vivid Ice-Cyan (#67E8F9/#A4CEFE) + Lavender (#A78BFA/#C084FC) + Cobalt Blue (#3B82F6)
     ------------------------------------------------------------------------ */
  (function initVolumetricGodRays() {
    const canvas = document.getElementById('godrays-canvas');
    if (!canvas) return;
    const gl = canvas.getContext('webgl', { alpha: true, depth: false, stencil: false, premultipliedAlpha: false }) ||
               canvas.getContext('experimental-webgl', { alpha: true, depth: false, stencil: false, premultipliedAlpha: false });
    if (!gl) return;

    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const VS = `
      attribute vec2 aPos;
      varying vec2 vUv;
      void main() {
        vUv = aPos * 0.5 + 0.5;
        gl_Position = vec4(aPos, 0.0, 1.0);
      }
    `;

    const FS = `
      precision highp float;
      varying vec2 vUv;
      uniform float uTime;
      uniform vec2 uRes;
      uniform float uLight;
      uniform sampler2D uTexDark;
      uniform sampler2D uTexLight;
      uniform float uHasDark;
      uniform float uHasLight;

      float hash(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash(i);
        float b = hash(i + vec2(1.0, 0.0));
        float c = hash(i + vec2(0.0, 1.0));
        float d = hash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float amp = 0.52;
        mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
        for (int i = 0; i < 4; i++) {
          v += amp * noise(p);
          p = rot * p * 2.04 + vec2(1.7, 9.2);
          amp *= 0.5;
        }
        return v;
      }

      // Multi-harmonic undulating water surface height y in [0.895, 0.935]
      float surfaceHeight(float x, float t) {
        float w1 = sin(x * 5.2 + t * 0.55) * 0.011;
        float w2 = sin(x * 11.4 - t * 0.82 + 1.3) * 0.0055;
        float w3 = sin(x * 23.0 + t * 1.25 + 2.7) * 0.0022;
        float n  = (noise(vec2(x * 6.5 + t * 0.25, t * 0.18)) - 0.5) * 0.006;
        return 0.916 + w1 + w2 + w3 + n;
      }

      // Broad, silky volumetric light curtains slanting upper-right -> lower-left (↙)
      float rayField(vec2 uv, float depth, float t, float angle, float freq, float speed) {
        float xProj = (uv.x - 0.62) / (1.0 + depth * 0.65) + 0.62;
        float skewed = xProj - depth * angle;

        // Gentle coupling to the undulating water surface
        float entryH = surfaceHeight(skewed, t);
        float crestFocus = smoothstep(0.898, 0.934, entryH);

        float warp = fbm(vec2(skewed * 1.6 + t * speed * 0.35, depth * 1.1 - t * 0.06));
        float n1 = sin(skewed * freq + warp * 3.2 + t * speed) * 0.5 + 0.5;
        float n2 = fbm(vec2(skewed * freq * 0.42 - t * speed * 0.35, depth * 0.55 + warp * 0.9));

        // Soft volumetric profile: smoothly diffuses & merges with neighboring rays as depth increases
        float raw = smoothstep(0.14, 0.94, n1 * 0.48 + n2 * 0.52);
        float softness = mix(1.42, 0.78, smoothstep(0.0, 0.55, depth));
        float beam = pow(raw, softness);
        return beam * (0.68 + 0.42 * crestFocus);
      }

      void main() {
        vec2 uv = vUv;
        float t = uTime;

        // Live refracted water surface line & local slope
        float surfY  = surfaceHeight(uv.x, t);
        float surfY2 = surfaceHeight(uv.x + 0.004, t);
        float slope  = (surfY2 - surfY) / 0.004;

        // Depth below the undulating water surface (> 0 underwater, < 0 above surface)
        float signedDist = surfY - uv.y;
        float depth = max(0.0, signedDist);
        float underwaterMask = smoothstep(-0.012, 0.014, signedDist);

        // 1. Delicate Refracted Water Surface Meniscus (fine shimmering optical thread, no thick glow band)
        float meniscusDist = abs(signedDist);
        float glintMod = 0.55 + 0.45 * sin(uv.x * 18.0 + t * 0.9 + slope * 14.0);
        float surfaceLine = exp(-meniscusDist * 420.0) * (0.55 + 0.60 * abs(slope) * 14.0) * glintMod;
        float surfaceHalo = exp(-meniscusDist * 95.0) * 0.16;

        // Subtle secondary refracted ripple thread closely hugging the primary surface
        float surfBack = surfaceHeight(uv.x * 1.15 + 0.22, t * 0.75 + 2.4) + 0.007;
        float backLine = exp(-abs(surfBack - uv.y) * 340.0) * 0.16;

        // 2. Broad overlapping volumetric light curtains slanting toward bottom-left (↙)
        float rBroad   = rayField(uv, depth, t + 24.7, -0.28, 4.2,  0.14);
        float rPrimary = rayField(uv, depth, t,        -0.23, 7.6,  0.22);
        float rFine    = rayField(uv, depth, t + 11.3, -0.19, 12.2, 0.28);

        // Gentle ramp-in right below the waterline so the top of the rays never clumps/over-darkens
        float depthFadeIn = smoothstep(0.0, 0.055, depth);
        float attenFine  = exp(-depth * 3.20);
        float attenMid   = exp(-depth * 1.85);
        float attenBroad = exp(-depth * 1.25);
        float shafts = (rBroad * 0.58 * attenBroad + rPrimary * 0.52 * attenMid + rFine * 0.22 * attenFine) * underwaterMask * (0.35 + 0.65 * depthFadeIn);

        // 3. Soft shimmering caustic veil right underneath the refracted surface
        float causticWarp = fbm(vec2(uv.x * 5.2 + t * 0.18, depth * 4.5 - t * 0.24));
        float caustics = pow(1.0 - abs(sin((uv.x * 14.0 + causticWarp * 4.2) - t * 0.45)), 3.0);
        caustics *= exp(-depth * 8.5) * underwaterMask * 0.30;

        // 4. Deep volumetric underwater ambient scattering (unifies neighboring rays smoothly)
        float ambient = fbm(vec2(uv.x * 2.0 + t * 0.05, depth * 1.8 - t * 0.04)) * exp(-depth * 1.45) * underwaterMask * (0.30 + 0.70 * depthFadeIn);

        // Sample pre-smoothed 1D banner color ribbon at the ray's upper-right surface entry point (↙)
        float xProj      = (uv.x - 0.62) / (1.0 + depth * 0.65) + 0.62;
        float rayOriginX = clamp(xProj + depth * 0.24 + (causticWarp - 0.5) * 0.04, 0.02, 0.98);

        vec3 fbDark  = vec3(0.44, 0.64, 0.54);
        vec3 fbLight = vec3(0.56, 0.74, 0.68);

        vec3 rawDark  = (uHasDark  > 0.5) ? texture2D(uTexDark,  vec2(rayOriginX, 0.5)).rgb : fbDark;
        vec3 rawLight = (uHasLight > 0.5) ? texture2D(uTexLight, vec2(rayOriginX, 0.5)).rgb : fbLight;

        // Normalize sampled banner colors into clean, airy hues (prevents dark window/leaf shadows from turning muddy/black)
        float lumD = dot(rawDark, vec3(0.299, 0.587, 0.114));
        vec3 hueD  = rawDark / max(max(rawDark.r, max(rawDark.g, rawDark.b)), 0.06);
        vec3 vividDark = mix(vec3(dot(hueD, vec3(0.299, 0.587, 0.114))), hueD, 1.35);
        // Keep dark-mode rays luminous, soft & airy (modulated gently by source brightness, never dark/muddy)
        vec3 liftedDark = clamp(mix(vec3(0.55, 0.62, 0.60), vividDark, 0.72) * (0.62 + 0.30 * smoothstep(0.08, 0.55, lumD)), 0.22, 0.88);
        vec3 surfSampleDark = mix(liftedDark, vec3(0.86, 0.89, 0.86), 0.34);

        // Light mode (multiply): lift dark shadows into bright, transparent pastel watercolor tints (0.54 ~ 0.84)
        float lumL = dot(rawLight, vec3(0.299, 0.587, 0.114));
        vec3 hueL  = rawLight / max(max(rawLight.r, max(rawLight.g, rawLight.b)), 0.08);
        vec3 vividLight = mix(vec3(dot(hueL, vec3(0.299, 0.587, 0.114))), hueL, 1.45);
        // Map into airy sunlit pastel water range so even dark greenhouse leaves cast a light, clear aqua-sage wash
        vec3 tintedLight = mix(vec3(0.74, 0.84, 0.80), clamp(vividLight, 0.25, 0.95), 0.58);
        tintedLight = mix(tintedLight, vec3(0.58, 0.74, 0.68), smoothstep(0.68, 0.95, lumL) * 0.40);
        tintedLight = clamp(tintedLight, 0.48, 0.86);

        vec3 surfSampleLight = mix(tintedLight, vec3(0.52, 0.68, 0.64), 0.28);

        // Dark mode: pure volumetric god-rays tinted by the banner color directly above
        vec3 colorDark =
          liftedDark * (shafts * 1.15) +
          surfSampleDark * (caustics * 0.68) +
          liftedDark * (ambient * 0.42) +
          surfSampleDark * (surfaceLine * 0.80 + surfaceHalo * 0.40 + backLine * 0.36);

        // Light mode: airy sunlit watercolor/pool-caustic shafts tinted by the banner color directly above
        float lightWeight =
          shafts * 0.78 +
          caustics * 0.60 +
          ambient * 0.28 +
          surfaceLine * 0.68 + surfaceHalo * 0.24 + backLine * 0.22;

        vec3 colorLight =
          (tintedLight * (shafts * 0.78 + ambient * 0.28) +
           surfSampleLight * (caustics * 0.60 + surfaceLine * 0.68 + surfaceHalo * 0.24 + backLine * 0.22)) / max(lightWeight, 0.001);

        // Horizontal edge softening for volumetric shafts (keep surface wave spanning full width)
        float sideFade = smoothstep(0.0, 0.14, uv.x) * smoothstep(1.0, 0.86, uv.x);
        float edgeMask = mix(0.55 + 0.45 * sideFade, 1.0, clamp(surfaceLine + surfaceHalo, 0.0, 1.0));

        colorDark *= edgeMask;
        vec3 mappedDark = colorDark / (1.0 + colorDark * 0.48);
        float lumDark = max(mappedDark.r, max(mappedDark.g, mappedDark.b));
        float alphaDark = clamp(pow(lumDark, 0.84) * 0.88, 0.0, 0.84);

        // Airy watercolor/pool-caustic alpha curve in light mode
        float alphaLight = clamp(pow(lightWeight * edgeMask, 0.92) * 0.42, 0.0, 0.44);

        vec3 finalRgb = mix(mappedDark, colorLight, uLight);
        float finalAlpha = mix(alphaDark, alphaLight, uLight);

        gl_FragColor = vec4(finalRgb, finalAlpha);
      }
    `;

    function compile(type, src) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) return null;
      return s;
    }

    const vs = compile(gl.VERTEX_SHADER, VS);
    const fs = compile(gl.FRAGMENT_SHADER, FS);
    if (!vs || !fs) return;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const uTime     = gl.getUniformLocation(prog, 'uTime');
    const uRes      = gl.getUniformLocation(prog, 'uRes');
    const uLight    = gl.getUniformLocation(prog, 'uLight');
    const uTexDark  = gl.getUniformLocation(prog, 'uTexDark');
    const uTexLight = gl.getUniformLocation(prog, 'uTexLight');
    const uHasDark  = gl.getUniformLocation(prog, 'uHasDark');
    const uHasLight = gl.getUniformLocation(prog, 'uHasLight');

    let hasDark = 0.0;
    let hasLight = 0.0;

    function createBannerTexture(unit) {
      const tex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([90, 130, 115, 255]));
      return tex;
    }

    const texDark  = createBannerTexture(0);
    const texLight = createBannerTexture(1);

    // Downsample & smooth the banner's upper/mid band into a rich 40x1 horizontal color ribbon
    function buildColorRibbonCanvas(imgEl) {
      const w = 40;
      const mid = document.createElement('canvas');
      mid.width = 128;
      mid.height = 24;
      const mctx = mid.getContext('2d');
      mctx.imageSmoothingEnabled = true;
      mctx.imageSmoothingQuality = 'high';
      // Sample 15%..62% vertical slice of the banner (above/at waterline)
      const sy = Math.floor(imgEl.naturalHeight * 0.15);
      const sh = Math.max(1, Math.floor(imgEl.naturalHeight * 0.47));
      mctx.drawImage(imgEl, 0, sy, imgEl.naturalWidth, sh, 0, 0, 128, 24);

      const out = document.createElement('canvas');
      out.width = w;
      out.height = 1;
      const octx = out.getContext('2d');
      octx.imageSmoothingEnabled = true;
      octx.imageSmoothingQuality = 'high';
      octx.drawImage(mid, 0, 0, 128, 24, 0, 0, w, 1);

      // 2-pass horizontal smooth [0.25, 0.5, 0.25] keeps rich color zones while staying seamless
      const imgData = octx.getImageData(0, 0, w, 1);
      let d = imgData.data;
      for (let pass = 0; pass < 2; pass++) {
        const next = new Uint8ClampedArray(d.length);
        for (let i = 0; i < w; i++) {
          const iL = Math.max(0, i - 1) * 4;
          const iC = i * 4;
          const iR = Math.min(w - 1, i + 1) * 4;
          for (let c = 0; c < 3; c++) {
            next[iC + c] = Math.round(d[iL + c] * 0.25 + d[iC + c] * 0.50 + d[iR + c] * 0.25);
          }
          next[iC + 3] = 255;
        }
        d = next;
      }
      imgData.data.set(d);
      octx.putImageData(imgData, 0, 0);
      return out;
    }

    function bindImgToTex(imgEl, tex, unit, onReady) {
      if (!imgEl) return;
      function upload() {
        if (!imgEl.naturalWidth) return;
        try {
          const ribbon = buildColorRibbonCanvas(imgEl);
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, ribbon);
          onReady();
        } catch (e) { /* ignore cross-origin if external banner URL */ }
      }
      if (imgEl.complete && imgEl.naturalWidth > 0) {
        upload();
      } else {
        imgEl.addEventListener('load', upload, { once: true });
      }
    }

    bindImgToTex(document.querySelector('#banner img:not(.banner-img-light)'), texDark, 0, function () { hasDark = 1.0; });
    bindImgToTex(document.querySelector('#banner img.banner-img-light'), texLight, 1, function () { hasLight = 1.0; });

    function resize() {
      const rect = canvas.getBoundingClientRect();
      const scale = Math.min(window.devicePixelRatio || 1, 1.25) * 0.75;
      canvas.width  = Math.max(320, Math.round(rect.width * scale));
      canvas.height = Math.max(240, Math.round(rect.height * scale));
    }
    resize();
    window.addEventListener('resize', resize);

    let start = performance.now();
    let currentLight = document.documentElement.getAttribute('theme') === 'light' ? 1.0 : 0.0;
    function render(now) {
      if (!document.hidden) {
        const t = (now - start) * 0.001;
        const targetLight = document.documentElement.getAttribute('theme') === 'light' ? 1.0 : 0.0;
        currentLight += (targetLight - currentLight) * 0.12;
        if (Math.abs(targetLight - currentLight) < 0.002) currentLight = targetLight;

        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(prog);
        gl.uniform1f(uTime, t);
        gl.uniform2f(uRes, canvas.width, canvas.height);
        gl.uniform1f(uLight, currentLight);
        gl.uniform1i(uTexDark, 0);
        gl.uniform1i(uTexLight, 1);
        gl.uniform1f(uHasDark, hasDark);
        gl.uniform1f(uHasLight, hasLight);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texDark);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, texLight);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.enableVertexAttribArray(0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      if (!reducedMotion) {
        window.requestAnimationFrame(render);
      }
    }

    if (reducedMotion) {
      render(start + 4000);
    } else {
      window.requestAnimationFrame(render);
    }
  })();

  /* ------------------------------------------------------------------------
     1. Reliable Back-to-Top Button (fixes Vivia scroll container & click)
     ------------------------------------------------------------------------ */
  const backBtn = document.getElementById('back-to-top-btn');
  function getScrollTop() {
    return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
  }
  if (backBtn) {
    backBtn.removeAttribute('onclick');
    backBtn.addEventListener('click', function (e) {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      document.documentElement.scrollTo({ top: 0, behavior: 'smooth' });
      document.body.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  /* ------------------------------------------------------------------------
     2. Mobile / Tablet Dropdown Close on Outside Click & Escape
     ------------------------------------------------------------------------ */
  const navBtn = document.getElementById('nav-menu-btn');
  const navDropdown = document.getElementById('nav-dropdown');
  if (navBtn && navDropdown) {
    function syncNavBtnState() {
      const isOpen = !navDropdown.classList.contains('hidden');
      navBtn.classList.toggle('is-open', isOpen);
      navBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    }
    syncNavBtnState();
    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(syncNavBtnState).observe(navDropdown, {
        attributes: true,
        attributeFilter: ['class']
      });
    }
    document.addEventListener('click', function (e) {
      if (!navDropdown.classList.contains('hidden')) {
        if (!navDropdown.contains(e.target) && !navBtn.contains(e.target)) {
          navDropdown.classList.add('hidden');
        }
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        navDropdown.classList.add('hidden');
      }
    });
  }

  /* ------------------------------------------------------------------------
     3. Ensure External Links in Profile / Footer Open Safely in New Tab
     ------------------------------------------------------------------------ */
  document.querySelectorAll('.info-card .link-btn, #footer a').forEach(function (a) {
    const href = a.getAttribute('href') || '';
    if (/^https?:\/\//i.test(href)) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  });

  /* ------------------------------------------------------------------------
     4. Detect Full Article / Page View for Reading Enhancements
     ------------------------------------------------------------------------ */
  const fullArticle = document.querySelector('.article-inner:not(:has(.right-panel))');
  function bindScroll(fn) {
    window.addEventListener('scroll', fn, { passive: true });
    document.body.addEventListener('scroll', fn, { passive: true });
  }
  if (!fullArticle) {
    bindScroll(function () {
      if (backBtn) backBtn.classList.toggle('hide', getScrollTop() <= 320);
    });
    return;
  }

  const entry = fullArticle.querySelector('.article-entry');
  const isRegularPost = Boolean(
    document.querySelector('#nav:not(.is_home)') &&
    document.querySelector('#content-body > .article-type-post')
  );

  /* 4a. Reading Progress Bar + Back-to-Top Sync */
  const progress = document.createElement('div');
  progress.id = 'dt-reading-progress';
  document.body.appendChild(progress);

  function onScroll() {
    const top = getScrollTop();
    if (backBtn) backBtn.classList.toggle('hide', top <= 320);
    const scrollHeight = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
    const max = scrollHeight - window.innerHeight;
    if (max > 0) {
      progress.style.width = Math.min(100, Math.max(0, (top / max) * 100)) + '%';
    }
  }
  bindScroll(onScroll);
  onScroll();

  /* 4b. Append Estimated Reading Time to Byline Meta Bar */
  const metaBar = fullArticle.querySelector('.meta-info-bar');
  if (metaBar && entry) {
    const text = (entry.innerText || '').trim();
    const cn = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
    const en = (text.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[a-zA-Z0-9_]+/g) || []).length;
    const mins = Math.max(1, Math.round((cn + en) / 300));
    const readEl = document.createElement('div');
    readEl.className = 'need-seperator meta-info';
    readEl.textContent = '预计阅读 ' + mins + ' 分钟';
    metaBar.appendChild(readEl);
  }

  /* 4c. GitBook / Wiki Folder-Tree Sidebar & Breadcrumb in Reading Zone */
  function normalizePath(p) {
    try {
      return decodeURIComponent(String(p || ''))
        .replace(/index\.html$/i, '')
        .replace(/\/+$/, '') || '/';
    } catch (_) {
      return String(p || '').replace(/\/+$/, '') || '/';
    }
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Inverted-theme-color line-art folder SVG (supports closed & open flap states)
  function folderIconSvg() {
    return (
      '<svg class="wiki-folder-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path class="folder-closed-body" d="M3 6.5A2 2 0 0 1 5 4.5h4.2l2.1 2.3H19a2 2 0 0 1 2 2v8.7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6.5Z"/>' +
        '<g class="folder-open-flap">' +
          '<path d="M3 17.5V6.5A2 2 0 0 1 5 4.5h4.2l2.1 2.3H19a2 2 0 0 1 2 2v1.7"/>' +
          '<path d="M3 17.5a2 2 0 0 0 2 2h13.4a2 2 0 0 0 1.9-1.4l1.6-5.6a1.3 1.3 0 0 0-1.25-1.65H6.3a2 2 0 0 0-1.9 1.4L3 17.5Z"/>' +
        '</g>' +
      '</svg>'
    );
  }

  function chevronSvg() {
    return (
      '<svg class="wiki-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<polyline points="9 6 15 12 9 18"></polyline>' +
      '</svg>'
    );
  }

  function countFolderPosts(folder) {
    let total = (folder.posts || []).length;
    (folder.children || []).forEach(function (child) {
      total += countFolderPosts(child);
    });
    return total;
  }

  if (isRegularPost && Array.isArray(window.__VIVIA_WIKI_TREE__)) {
    const sidebar = document.getElementById('sidebar');
    const currentPath = normalizePath(window.location.pathname);
    const totalWikiPosts = window.__VIVIA_WIKI_TREE__.reduce(function (sum, f) {
      return sum + countFolderPosts(f);
    }, 0);
    const openAllByDefault = totalWikiPosts <= 25;
    let matchedTrail = null;

    function buildFolderHtml(folder, trail) {
      const nextTrail = trail.concat([{ name: folder.name, url: folder.url }]);
      let containsCurrent = false;

      const childFoldersHtml = (folder.children || []).map(function (child) {
        const res = buildFolderHtml(child, nextTrail);
        if (res.hasCurrent) containsCurrent = true;
        return res.html;
      }).join('');

      const postsHtml = (folder.posts || []).map(function (post) {
        const isCurrent = normalizePath(post.url) === currentPath || normalizePath(post.path) === currentPath;
        if (isCurrent) {
          containsCurrent = true;
          matchedTrail = nextTrail;
        }
        return (
          '<li class="wiki-post-item">' +
            '<a class="wiki-post-link' + (isCurrent ? ' is-current' : '') + '" href="' + escapeHtml(post.url) + '" title="' + escapeHtml(post.title) + '">' +
              escapeHtml(post.title) +
            '</a>' +
          '</li>'
        );
      }).join('');

      const totalCount = countFolderPosts(folder);
      const isOpen = containsCurrent || openAllByDefault;

      const html =
        '<li class="wiki-folder-node' + (isOpen ? ' is-open' : '') + '">' +
          '<button type="button" class="wiki-folder-row" aria-expanded="' + (isOpen ? 'true' : 'false') + '">' +
            chevronSvg() +
            folderIconSvg() +
            '<span class="wiki-folder-name">' + escapeHtml(folder.name) + '</span>' +
            '<span class="wiki-folder-count">' + totalCount + '</span>' +
          '</button>' +
          '<div class="wiki-folder-children">' +
            (childFoldersHtml ? '<ul class="wiki-folder-list">' + childFoldersHtml + '</ul>' : '') +
            (postsHtml ? '<ul class="wiki-post-sublist">' + postsHtml + '</ul>' : '') +
          '</div>' +
        '</li>';

      return { html: html, hasCurrent: containsCurrent };
    }

    if (sidebar) {
      const treeHtml = window.__VIVIA_WIKI_TREE__.map(function (folder) {
        return buildFolderHtml(folder, []).html;
      }).join('');

      const wikiWrap = document.createElement('div');
      wikiWrap.className = 'widget-wrap wiki-sidebar-wrap';
      wikiWrap.innerHTML =
        '<div class="widget wiki-sidebar-card">' +
          '<div class="wiki-sidebar-header">' +
            '<h3 class="widget-title">知识目录</h3>' +
            '<button type="button" class="wiki-toggle-all-btn" data-action="' + (openAllByDefault ? 'collapse' : 'expand') + '">' +
              (openAllByDefault ? '全部折叠' : '全部展开') +
            '</button>' +
          '</div>' +
          '<div class="wiki-tree-scroll">' +
            '<ul class="wiki-folder-list">' + treeHtml + '</ul>' +
          '</div>' +
        '</div>';

      sidebar.insertBefore(wikiWrap, sidebar.firstChild);

      // Folder expand/collapse click bindings
      wikiWrap.querySelectorAll('.wiki-folder-row').forEach(function (btn) {
        btn.addEventListener('click', function () {
          const node = btn.closest('.wiki-folder-node');
          if (!node) return;
          const open = node.classList.toggle('is-open');
          btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        });
      });

      // Expand / Collapse All toggle
      const toggleAllBtn = wikiWrap.querySelector('.wiki-toggle-all-btn');
      if (toggleAllBtn) {
        toggleAllBtn.addEventListener('click', function () {
          const nodes = wikiWrap.querySelectorAll('.wiki-folder-node');
          const collapsing = toggleAllBtn.getAttribute('data-action') === 'collapse';
          nodes.forEach(function (n) {
            n.classList.toggle('is-open', !collapsing);
            const row = n.querySelector(':scope > .wiki-folder-row');
            if (row) row.setAttribute('aria-expanded', !collapsing ? 'true' : 'false');
          });
          toggleAllBtn.setAttribute('data-action', collapsing ? 'expand' : 'collapse');
          toggleAllBtn.textContent = collapsing ? '全部展开' : '全部折叠';
        });
      }

      // Scroll current article into view inside sidebar tree
      const activeLink = wikiWrap.querySelector('.wiki-post-link.is-current');
      if (activeLink) {
        activeLink.scrollIntoView({ block: 'nearest' });
      }
    }

    // Inject GitBook / Wiki Category Breadcrumb at top of Article Header
    const articleHeader = fullArticle.querySelector('.article-header');
    if (articleHeader && matchedTrail && matchedTrail.length) {
      const bc = document.createElement('nav');
      bc.className = 'wiki-breadcrumb';
      bc.setAttribute('aria-label', '分类路径');
      bc.innerHTML = matchedTrail.map(function (seg) {
        if (seg.url) {
          return '<a href="' + escapeHtml(seg.url) + '">' + folderIconSvg() + '<span>' + escapeHtml(seg.name) + '</span></a>';
        }
        return '<span>' + folderIconSvg() + ' ' + escapeHtml(seg.name) + '</span>';
      }).join('<span class="wiki-bc-sep">/</span>');
      articleHeader.insertBefore(bc, articleHeader.firstChild);
    }
  }

  if (!entry) return;

  /* 4d. Distill Code Block Header + Language Label + One-Click Copy Button */
  entry.querySelectorAll('figure.highlight').forEach(function (fig) {
    if (fig.querySelector('.dt-code-header')) return;
    const langClass = Array.from(fig.classList).find(function (c) { return c !== 'highlight'; });
    const lang = (langClass || 'code').replace('c++', 'C++').toUpperCase();
    const table = fig.querySelector('table');
    const codePre = fig.querySelector('.code pre') || fig.querySelector('pre');
    if (!codePre) return;

    const header = document.createElement('div');
    header.className = 'dt-code-header';
    header.innerHTML =
      '<span class="dt-code-lang">' + lang + '</span>' +
      '<button type="button" class="dt-copy-btn">复制代码</button>';

    if (table) {
      const wrap = document.createElement('div');
      wrap.className = 'dt-code-scroll';
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
    }
    fig.insertBefore(header, fig.firstChild);

    const copyBtn = header.querySelector('.dt-copy-btn');
    copyBtn.addEventListener('click', function () {
      const raw = codePre.innerText;
      navigator.clipboard.writeText(raw).then(function () {
        copyBtn.textContent = '已复制 ✓';
        copyBtn.classList.add('copied');
        setTimeout(function () {
          copyBtn.textContent = '复制代码';
          copyBtn.classList.remove('copied');
        }, 1600);
      });
    });
  });

  /* 4e. Sidebar TOC on Standalone Pages (e.g. /about if it ever has headings) */
  const stickySidebar = isRegularPost ? null : document.querySelector('#sidebar .sticky');
  const headings = Array.from(entry.querySelectorAll('h1, h2, h3')).filter(function (h) {
    return !h.closest('details');
  });

  if (stickySidebar && headings.length >= 2) {
    headings.forEach(function (h, idx) {
      if (!h.id) h.id = 'section-' + (idx + 1);
    });

    const tocWrap = document.createElement('div');
    tocWrap.className = 'widget-wrap dt-toc-widget';
    const itemsHtml = headings.map(function (h) {
      const depth = h.tagName === 'H3' ? 'depth-3' : 'depth-2';
      const label = (h.textContent || '').trim().replace(/</g, '&lt;');
      return '<li class="dt-toc-item ' + depth + '"><a href="#' + encodeURIComponent(h.id) + '">' + label + '</a></li>';
    }).join('');

    tocWrap.innerHTML =
      '<div class="widget">' +
        '<h3 class="widget-title">本文目录</h3>' +
        '<ul class="dt-toc-list">' + itemsHtml + '</ul>' +
      '</div>';

    stickySidebar.insertBefore(tocWrap, stickySidebar.firstChild);

    const tocLinks = Array.from(tocWrap.querySelectorAll('.dt-toc-item a'));
    function updateActiveToc() {
      const y = getScrollTop() + 120;
      let activeIdx = 0;
      for (let i = 0; i < headings.length; i++) {
        const rectTop = headings[i].getBoundingClientRect().top + getScrollTop();
        if (rectTop <= y) activeIdx = i;
        else break;
      }
      tocLinks.forEach(function (a, idx) {
        a.classList.toggle('active', idx === activeIdx);
      });
    }
    bindScroll(updateActiveToc);
    updateActiveToc();
  }
})();
