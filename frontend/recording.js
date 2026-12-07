"use strict";

const DiscRecording = (() => {
  const spectrumSize = 512;
  const spectrumRows = 5;
  const spectrumRange = 3;
  const designFactor = .60;
  const primaries = [620, 535, 458, 313];
  const wavelengths = [380, 780];

  // Wyman, Sloan and Shirley, 1931 standard observer fit.
  // https://jcgt.org/published/0002/02/01/
  const matchingCurves = [
    [[442, .0624, .0374, .362], [599.8, .0264, .0323, 1.056], [501.1, .0490, .0382, -.065]],
    [[568.8, .0213, .0247, .821], [530.9, .0613, .0322, .286]],
    [[437, .0845, .0278, 1.217], [459, .0385, .0725, .681]],
  ];

  function matchingColor(wavelength) {
    if (wavelength < wavelengths[0] || wavelength > wavelengths[1]) return [0, 0, 0];

    return matchingCurves.map((lobes) => {
      const sum = lobes.reduce((total, [center, left, right, amplitude]) => {
        const offset = (wavelength - center) * (wavelength < center ? left : right);
        return total + amplitude * Math.exp(-.5 * offset * offset);
      }, 0);
      return Math.max(0, sum);
    });
  }

  function lineColor(primary, factor) {
    const period = primaries[primary] / designFactor;
    const center = period * factor;
    // Finite coherent stretches broaden the spectral line. The UV pattern has
    // no deliberate phase diversity and uses a narrower effective linewidth.
    const coherenceNm = primary === 3 ? 82400 : 20600;
    const sigma = center * period / (coherenceNm * 2.355);
    const weights = [.0545, .2442, .4026, .2442, .0545];
    const xyz = [0, 0, 0];
    for (let index = 0; index < weights.length; index++) {
      const wavelength = center + (index - 2) * sigma;
      const sample = matchingColor(wavelength);
      const radiance = weights[index] * wavelength / primaries[primary];
      for (let channel = 0; channel < 3; channel++) {
        xyz[channel] += radiance * sample[channel];
      }
    }
    return xyz;
  }

  function xyzToSrgb([x, y, z]) {
    return [
      3.24097 * x - 1.53738 * y - .49861 * z,
      -.96924 * x + 1.87597 * y + .04156 * z,
      .05563 * x - .20398 * y + 1.05697 * z,
    ];
  }

  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }

  function areaMatrix() {
    // Solve the linear area mixture at the design angle under neutral light.
    const [red, green, blue] = [0, 1, 2].map((index) => xyzToSrgb(lineColor(index, designFactor)));
    const cofactors = [cross(green, blue), cross(blue, red), cross(red, green)];
    const determinant = red.reduce((total, value, index) => total + value * cofactors[0][index], 0);
    const inverse = cofactors.map((row) => row.map((value) => value / determinant));
    const whiteArea = inverse.reduce((total, row) => total + Math.max(0, row[0] + row[1] + row[2]), 0);
    return new Float32Array([0, 1, 2].flatMap((column) => inverse.map((row) => row[column] / whiteArea)));
  }

  function makeSpectrum() {
    const pixels = new Uint8Array(spectrumSize * spectrumRows * 4);
    for (let index = 0; index < spectrumSize; index++) {
      const position = index / (spectrumSize - 1);
      const sample = [matchingColor(wavelengths[0] + (wavelengths[1] - wavelengths[0]) * position)];
      primaries.forEach((_, primary) => sample.push(lineColor(primary, 2 * position)));

      sample.forEach((xyz, row) => {
        const offset = 4 * (row * spectrumSize + index);
        xyz.forEach((value, channel) => {
          pixels[offset + channel] = Math.round(255 * Math.min(1, value / spectrumRange));
        });
        pixels[offset + 3] = 255;
      });
    }
    return pixels;
  }

  const fragmentSource = `
    precision highp float;
    varying vec2 vPoint;
    uniform sampler2D uCover;
    uniform vec2 uCoverSize;
    uniform mat3 uAreaMix;
    uniform vec2 uWritable;
    uniform float uTrackPitch;
    uniform float uFrameLength;
    uniform float uRadialFootprint;
    uniform float uTrackCount;
    uniform bool uColorMode;

    const float turn = 6.283185307;

    vec4 sourceAt(vec2 point) {
      vec2 uv = point / (2.0 * uCoverSize) + .5;
      vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
      return texture2D(uCover, uv) * inside.x * inside.y;
    }

    void main() {
      float radius = length(vPoint);
      if (radius <= uWritable.x || radius >= uWritable.y) {
        gl_FragColor = vec4(0.0);
        return;
      }

      // Locate the nearest frame on the nominal Archimedean spiral.
      float azimuth = atan(vPoint.y, vPoint.x);
      float phase = azimuth / turn + .5;
      float track = floor((radius - uWritable.x) / uTrackPitch - phase);
      float trackRadius = uWritable.x + (track + phase + .5) * uTrackPitch;
      float frames = floor(turn * trackRadius / uFrameLength + .5);
      float frameCenter = ((floor(phase * frames) + .5) / frames - .5) * turn;
      vec2 radial = vec2(cos(frameCenter), sin(frameCenter));
      vec2 tangent = vec2(-radial.y, radial.x);
      vec2 origin = radial * trackRadius;

      // Average the target over the finite frame and across unresolved tracks.
      vec2 along = .3873 * uFrameLength * tangent;
      vec2 across = .2887 * uRadialFootprint * radial;
      vec4 left = (sourceAt(origin - along - across) + sourceAt(origin - along + across)) * .5;
      vec4 middle = (sourceAt(origin - across) + sourceAt(origin + across)) * .5;
      vec4 right = (sourceAt(origin + along - across) + sourceAt(origin + along + across)) * .5;
      vec4 target = (5.0 * left + 8.0 * middle + 5.0 * right) / 18.0;

      vec3 areas;
      if (uColorMode) {
        areas = max(vec3(0.0), uAreaMix * target.rgb);
        areas *= target.a / max(max(target.a, dot(areas, vec3(1.0))), .00001);
      } else {
        float luminance = dot(target.rgb, vec3(.2126, .7152, .0722));
        areas = vec3(luminance, 0.0, 0.0);
      }

      // Round the cumulative areas to whole track counts. The remaining
      // written area uses the dark pattern and the uncovered area stays blank.
      vec4 cumulative = vec4(areas.r, areas.r + areas.g, dot(areas, vec3(1.0)), target.a);
      cumulative = floor(cumulative * uTrackCount + .5) / uTrackCount;
      gl_FragColor = cumulative - vec4(0.0, cumulative.xyz);
    }
  `;

  return { areaMatrix, fragmentSource, makeSpectrum, spectrumRange, spectrumRows, spectrumSize };
})();
