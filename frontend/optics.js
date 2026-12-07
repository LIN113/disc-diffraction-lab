"use strict";

// Nominal track geometry for a 120 mm disc. Frame lengths follow the CD EFM
// and DVD sync frames and the Blu-ray track-by-frame area-mixing cell.
// https://www.ecma-international.org/wp-content/uploads/cc-2011-016.pdf#page=6
// https://github.com/r-value/RayInk/blob/master/docs/how-it-works.md
const DiscOptics = (() => {
  const diameterMm = 120;
  const radiusMm = diameterMm / 2;
  const viewDistanceMm = 300;
  const cameraDistance = viewDistanceMm / radiusMm;
  const observerFootprintMm = .055 * viewDistanceMm / 300;
  const outerRadius = .963;
  const linearChannel = Float32Array.from({ length: 256 }, (_, index) => {
    const value = index / 255;
    return 255 * (value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  });
  const media = {
    cd: { pitch: 1600, frame: .170, innerRadius: .416, tint: [.037, .050, .048] },
    dvd: { pitch: 740, frame: .198, innerRadius: .400, tint: [.014, .024, .045] },
    bd: { pitch: 320, frame: .144, innerRadius: .400, tint: [.009, .018, .034], parity: 65 / 496 },
  };

  const vertexSource = `
    attribute vec2 aPosition;
    varying vec2 vPoint;

    void main() {
      vPoint = vec2(aPosition.x, -aPosition.y);
      gl_Position = vec4(aPosition, 0.0, 1.0);
    }
  `;

  const fragmentSource = `
    precision highp float;
    varying vec2 vPoint;
    uniform sampler2D uMarks;
    uniform sampler2D uSpectra;
    uniform mat3 uWorldToDisc;
    uniform vec3 uTint;
    uniform float uCameraDistance;
    uniform float uPixelSize;
    uniform float uPitch;
    uniform float uInnerRadius;
    uniform float uParityFraction;
    uniform float uEngraving;
    uniform float uSpectrum;
    uniform bool uColorMode;

    const float radiusMm = ${radiusMm.toFixed(1)};
    const float outerRadius = ${outerRadius};

    float bell(float x) {
      return exp(-x * x);
    }

    vec3 spectralSample(float row, float position) {
      float width = ${DiscRecording.spectrumSize.toFixed(1)};
      float height = ${DiscRecording.spectrumRows.toFixed(1)};
      vec2 uv = vec2((.5 + clamp(position, 0.0, 1.0) * (width - 1.0)) / width, (row + .5) / height);
      return ${DiscRecording.spectrumRange.toFixed(1)} * texture2D(uSpectra, uv).rgb;
    }

    vec3 monochromatic(float wavelength) {
      float visible = step(380.0, wavelength) * (1.0 - step(780.0, wavelength));
      return visible * spectralSample(0.0, (wavelength - 380.0) / 400.0);
    }

    vec3 displaySpectrum(vec3 xyz) {
      mat3 toSrgb = mat3(
        3.24097, -.96924, .05563,
        -1.53738, 1.87597, -.20398,
        -.49861, .04156, 1.05697
      );
      return max(toSrgb * xyz, vec3(0.0));
    }

    float coatingTransmission(float cosine) {
      // Schlick approximation for air against a transparent polymer.
      float fresnel = .049 + .951 * pow(1.0 - max(cosine, 0.0), 5.0);
      return (1.0 - fresnel) * smoothstep(0.0, .18, cosine);
    }

    vec3 radialDiffraction(vec3 light, vec3 view, vec2 radial, vec2 tangent) {
      // Both directions point away from the surface. Their sum gives the
      // tangential momentum change. The parallel coating preserves it.
      vec2 delta = (light + view).xy;
      float acrossTracks = abs(dot(delta, radial));
      float alongTracks = dot(delta, tangent);
      float wavelength = uPitch * acrossTracks;
      float aperture = bell(alongTracks / .093);
      vec3 orders = monochromatic(wavelength)
        + .44 * monochromatic(wavelength / 2.0)
        + .26 * monochromatic(wavelength / 3.0)
        + .14 * monochromatic(wavelength / 4.0);
      return orders * aperture * coatingTransmission(light.z);
    }

    float ringOverlap(float radius, float center, float width) {
      float pixelWidth = uPixelSize * radiusMm;
      float low = max(radius - pixelWidth * .5, center - width * .5);
      float high = min(radius + pixelWidth * .5, center + width * .5);
      return max(0.0, high - low) / pixelWidth;
    }

    float parityArcs(float radius) {
      // A parity tail stays aligned where a turn is 3, 4 or 5 clusters long.
      // This uses a nominal circumferential phase and a .06 mm observed width.
      const float clusterLength = 71.68;
      const float turn = 6.283185307;
      float mm = radius * radiusMm;
      float aligned = ringOverlap(mm, 3.0 * clusterLength / turn, .06)
        + ringOverlap(mm, 4.0 * clusterLength / turn, .06)
        + ringOverlap(mm, 5.0 * clusterLength / turn, .06);
      float arcPosition = fract(mm * (atan(vPoint.y, vPoint.x) + 3.14159265) / clusterLength);
      return aligned * step(1.0 - uParityFraction, arcPosition);
    }

    float speckle() {
      // Approximate a phase-diverse signal after averaging independent 40 um
      // grains inside the displayed footprint. The grains stay on the disc.
      float footprintMm = max(.04, radiusMm * uPixelSize);
      vec2 cell = floor((vPoint * radiusMm + vec2(31.37, 19.72)) / footprintMm);
      float uniformNoise = fract(sin(dot(cell, vec2(33.3, 83.7))) * 43758.5453);
      float rms = .34 * .04 / footprintMm;
      return 1.0 + (uniformNoise - .5) * 3.4641 * rms;
    }

    vec3 colorGratings(float radius, vec3 light, vec3 view, vec2 tangent, vec4 areas) {
      // The LUT describes finite-width spectra at K = abs(dot(L + V, tangent)).
      // Blend energy from the four recorded area fractions before conversion.
      vec2 delta = (light + view).xy;
      float factor = abs(dot(delta, tangent));
      float sector = pow(clamp(factor / max(length(delta), .001), 0.0, 1.0), 4.0);
      float atlasPosition = factor / 2.0;
      vec3 xyz = areas.r * spectralSample(1.0, atlasPosition)
        + areas.g * spectralSample(2.0, atlasPosition)
        + areas.b * spectralSample(3.0, atlasPosition)
        + areas.a * spectralSample(4.0, atlasPosition);
      float controlled = 1.0 - uParityFraction;
      float coherence = 1.0;
      if (uParityFraction > 0.0) {
        coherence = speckle() * (1.0 - .86 * parityArcs(radius));
      }
      // RayInk's nominal grating efficiency is (0.948 * 2/pi)^2.
      float efficiency = .364;
      float keyExposure = 1.60;
      return keyExposure * efficiency * controlled * coherence * sector
        * coatingTransmission(light.z) * displaySpectrum(xyz);
    }

    float ring(float radius, float center, float width) {
      return 1.0 - smoothstep(width * .34, width, abs(radius - center));
    }

    vec3 chrome(float radius, vec2 radial, vec3 view, vec3 fill) {
      vec2 lightSide = normalize((view + fill).xy + vec2(.01, -.02));
      float facing = dot(radial, lightSide);

      if (radius >= outerRadius) {
        float bevel = .028 + .24 * ring(radius, .989, .009) + .43 * ring(radius, .994, .004);
        return vec3(.79, .87, 1.0) * bevel * (.73 + .27 * facing);
      }

      float hub = (radius - .125) / (uInnerRadius - .125);
      float reflection = .130 * pow(.5 + .5 * facing, 6.0) + .080 * pow(.5 - .5 * facing, 10.0);
      float steel = .035 + reflection * (.42 + .58 * ring(hub, .55, .47))
        + .44 * ring(hub, .024, .021)
        + .12 * ring(hub, .109, .059)
        - .026 * ring(hub, .205, .048)
        + .065 * ring(hub, .316, .094)
        + .10 * ring(hub, .636, .029)
        + .018 * ring(hub, .769, .140)
        - .035 * ring(hub, .857, .042)
        + .26 * ring(hub, .934, .018)
        + .07 * ring(hub, .981, .018);
      return mix(vec3(.78, .88, 1.0), vec3(.96, .94, .90), .5 + .5 * facing) * max(steel, .007);
    }

    vec3 recordingSurface(float radius, vec2 radial, vec3 view, vec3 fill) {
      vec2 tangent = vec2(-radial.y, radial.x);
      vec3 halfVector = normalize(view + fill);
      float mirror = .016 * pow(max(halfVector.z, 0.0), 21.0)
        + .039 * pow(max(halfVector.z, 0.0), 125.0);
      float sheen = abs(dot(radial, normalize(halfVector.xy + vec2(.011, -.023))));
      vec3 polished = uTint * (.46 + .50 * pow(sheen, 4.0)) + mirror * vec3(.63, .80, 1.0);

      vec3 colorLight = uWorldToDisc * normalize(vec3(-.259, -.795, .549));
      vec3 untreatedRainbow = vec3(0.0);
      if (uSpectrum > 0.0) {
        if (uColorMode) {
          untreatedRainbow = .58 * displaySpectrum(radialDiffraction(colorLight, view, radial, tangent));
        } else {
          vec3 lightRight = uWorldToDisc * normalize(vec3(.405, -.812, .416));
          vec3 lightLeft = uWorldToDisc * normalize(vec3(-.990, -.077, .100));
          vec3 lightLow = uWorldToDisc * normalize(vec3(.284, .570, .777));
          vec3 xyz = .57 * radialDiffraction(lightRight, view, radial, tangent)
            + .56 * radialDiffraction(lightLeft, view, radial, tangent)
            + .43 * radialDiffraction(lightLow, view, radial, tangent);
          untreatedRainbow = displaySpectrum(xyz);
        }
      }

      vec2 recordedUv = vec2(vPoint.x, -vPoint.y) * .5 + .5;
      vec4 marks = texture2D(uMarks, recordedUv);
      float coverage = clamp(dot(marks, vec4(1.0)), 0.0, 1.0) * uEngraving;
      vec3 reflected = polished + uSpectrum * untreatedRainbow;
      if (uColorMode) {
        // The uncontrollable frames contribute broadband haze even on dark marks.
        vec3 haze = vec3(.81, .91, 1.0) * (.002 + .037 * uParityFraction);
        vec3 writtenBase = .57 * polished + haze + .10 * uSpectrum * untreatedRainbow;
        reflected = mix(reflected, writtenBase, coverage);
        if (uSpectrum > 0.0 && coverage > 0.0) {
          reflected += uEngraving * uSpectrum * colorGratings(radius, colorLight, view, tangent, marks);
        }
      } else {
        float brightArea = marks.r * uEngraving;
        float darkArea = marks.a * uEngraving;
        vec3 roughScatter = vec3(.44, .48, .53) * (.28 + .53 * max(fill.z, 0.0));
        reflected = polished * (1.0 - brightArea - .22 * darkArea)
          + roughScatter * brightArea
          + uSpectrum * untreatedRainbow * (1.0 - .58 * darkArea - .76 * brightArea);
      }
      return reflected * coatingTransmission(view.z);
    }

    void main() {
      float radius = length(vPoint);
      if (radius < .125 - uPixelSize || radius > 1.0) discard;

      float alpha = smoothstep(.125 - uPixelSize, .125 + uPixelSize, radius)
        * (1.0 - smoothstep(1.0 - uPixelSize, 1.0, radius));
      vec2 radial = vPoint / radius;
      vec3 eye = uWorldToDisc * vec3(0.0, 0.0, uCameraDistance);
      vec3 view = normalize(eye - vec3(vPoint, 0.0));
      vec3 fill = uWorldToDisc * normalize(vec3(-.20, -.44, .876));
      vec3 linear = radius <= uInnerRadius || radius >= outerRadius
        ? chrome(radius, radial, view, fill)
        : recordingSurface(radius, radial, view, fill);
      linear = clamp(linear, 0.0, 1.0);
      vec3 srgb = mix(12.92 * linear, 1.055 * pow(linear, vec3(1.0 / 2.4)) - .055,
        step(vec3(.0031308), linear));
      gl_FragColor = vec4(srgb, alpha);
    }
  `;

  function compile(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(message || "无法编译盘面着色器。");
    }
    return shader;
  }

  function linkProgram(gl, vertex, source) {
    const fragment = compile(gl, gl.FRAGMENT_SHADER, source);
    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.bindAttribLocation(program, 0, "aPosition");
    gl.linkProgram(program);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const message = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(message || "无法初始化盘面着色器。");
    }
    return program;
  }

  function uniformLocations(gl, program, names) {
    return Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(program, name)]));
  }

  function createTexture(gl, unit, width, height, pixels = null) {
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return texture;
  }

  // Inverse of the same rotateX / rotateY pair applied to the canvas in CSS.
  function updateRotation(matrix, angleX, angleY) {
    const x = angleX * Math.PI / 180;
    const y = angleY * Math.PI / 180;
    const cx = Math.cos(x);
    const sx = Math.sin(x);
    const cy = Math.cos(y);
    const sy = Math.sin(y);
    matrix.set([cy, 0, sy, sy * sx, cx, -cy * sx, -sy * cx, sx, cy * cx]);
  }

  function create(canvas) {
    const gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
    });
    if (!gl) throw new Error("WebGL 不可用。");

    const vertex = compile(gl, gl.VERTEX_SHADER, vertexSource);
    const program = linkProgram(gl, vertex, fragmentSource);
    const recordingProgram = linkProgram(gl, vertex, DiscRecording.fragmentSource);
    gl.deleteShader(vertex);

    const positions = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, positions);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const uniforms = uniformLocations(gl, program, ["uMarks", "uSpectra", "uWorldToDisc", "uTint",
      "uCameraDistance", "uPixelSize", "uPitch", "uInnerRadius", "uParityFraction",
      "uEngraving", "uSpectrum", "uColorMode"]);
    const writing = uniformLocations(gl, recordingProgram, ["uCover", "uCoverSize", "uAreaMix", "uWritable",
      "uTrackPitch", "uFrameLength", "uRadialFootprint", "uTrackCount", "uColorMode"]);

    const hardwareMax = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const maxImageSize = Math.min(2048, hardwareMax);
    const markResolution = 2 ** Math.floor(Math.log2(Math.min(1024, hardwareMax)));
    const radialFootprintMm = Math.hypot(observerFootprintMm, diameterMm / markResolution);
    const cover = createTexture(gl, 0, 1, 1, new Uint8Array(4));
    const marks = createTexture(gl, 1, markResolution, markResolution);
    createTexture(gl, 2, DiscRecording.spectrumSize, DiscRecording.spectrumRows, DiscRecording.makeSpectrum());
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, marks, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error("无法创建轨道记录图。");
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const rotation = new Float32Array(9);
    let coverWidth = 1;
    let coverHeight = 1;
    let recordedMedia = null;
    let recordedScale = 0;
    let recordedColor = false;

    gl.useProgram(recordingProgram);
    gl.uniform1i(writing.uCover, 0);
    gl.uniformMatrix3fv(writing.uAreaMix, false, DiscRecording.areaMatrix());
    gl.useProgram(program);
    gl.uniform1i(uniforms.uMarks, 1);
    gl.uniform1i(uniforms.uSpectra, 2);
    gl.disable(gl.DITHER);
    gl.clearColor(0, 0, 0, 0);

    function setCover(image) {
      if (gl.isContextLost()) return;
      const width = image.naturalWidth;
      const height = image.naturalHeight;
      if (!width || !height) throw new Error("封面图像没有可用的尺寸。");

      const longestSide = Math.max(width, height);
      const scale = Math.min(1, maxImageSize / longestSide);
      const raster = document.createElement("canvas");
      raster.width = Math.max(1, Math.round(width * scale));
      raster.height = Math.max(1, Math.round(height * scale));
      const context = raster.getContext("2d");
      context.drawImage(image, 0, 0, raster.width, raster.height);
      const { data } = context.getImageData(0, 0, raster.width, raster.height);

      // Store associated linear light so interpolation conserves energy and
      // fully transparent source pixels contribute no light to nearby marks.
      for (let offset = 0; offset < data.length; offset += 4) {
        const opacity = data[offset + 3] / 255;
        data[offset] = opacity * linearChannel[data[offset]];
        data[offset + 1] = opacity * linearChannel[data[offset + 1]];
        data[offset + 2] = opacity * linearChannel[data[offset + 2]];
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, cover);
      const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, raster.width, raster.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      coverWidth = width / longestSide;
      coverHeight = height / longestSide;
      recordedMedia = null;
    }

    function writeTracks(preset, scale, color) {
      const trackPitchMm = preset.pitch / 1e6;
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.viewport(0, 0, markResolution, markResolution);
      gl.useProgram(recordingProgram);
      gl.uniform2f(writing.uCoverSize, coverWidth * scale, coverHeight * scale);
      gl.uniform2f(writing.uWritable, preset.innerRadius, outerRadius);
      gl.uniform1f(writing.uTrackPitch, trackPitchMm / radiusMm);
      gl.uniform1f(writing.uFrameLength, preset.frame / radiusMm);
      gl.uniform1f(writing.uRadialFootprint, radialFootprintMm / radiusMm);
      gl.uniform1f(writing.uTrackCount, Math.max(1, Math.floor(radialFootprintMm / trackPitchMm)));
      gl.uniform1i(writing.uColorMode, color);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, marks);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.useProgram(program);
      recordedMedia = preset;
      recordedScale = scale;
      recordedColor = color;
    }

    function draw(settings) {
      const width = canvas.clientWidth;
      if (!width || gl.isContextLost()) return;

      const size = Math.min(1024, Math.max(1, Math.round(width * devicePixelRatio)));
      if (canvas.width !== size || canvas.height !== size) {
        canvas.width = size;
        canvas.height = size;
      }
      const preset = media[settings.media];
      const color = settings.media !== "cd" && settings.mode === "color";
      if (recordedMedia !== preset || recordedScale !== settings.scale || recordedColor !== color) {
        writeTracks(preset, settings.scale, color);
      }
      updateRotation(rotation, settings.angleX, settings.angleY);
      gl.viewport(0, 0, size, size);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniformMatrix3fv(uniforms.uWorldToDisc, false, rotation);
      gl.uniform3fv(uniforms.uTint, preset.tint);
      gl.uniform1f(uniforms.uCameraDistance, cameraDistance);
      gl.uniform1f(uniforms.uPixelSize, 2 / size);
      gl.uniform1f(uniforms.uPitch, preset.pitch);
      gl.uniform1f(uniforms.uInnerRadius, preset.innerRadius);
      gl.uniform1f(uniforms.uParityFraction, preset.parity ?? 0);
      gl.uniform1f(uniforms.uEngraving, settings.engraving);
      gl.uniform1f(uniforms.uSpectrum, settings.spectrum);
      gl.uniform1i(uniforms.uColorMode, color);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    return { draw, setCover };
  }

  return { create, diameterMm, viewDistanceMm };
})();
