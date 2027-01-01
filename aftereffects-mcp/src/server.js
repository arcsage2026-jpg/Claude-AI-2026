// Tool definitions for the After Effects MCP server.

import { appendFile, readFile } from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { AEBridge, DEFAULT_BRIDGE_DIR } from './bridge.js';
import { loadBrand, resolveColor, resolveFont } from './brand.js';
import { parseSubtitles, wrapCaption } from './captions.js';

export function createServer({
  bridge = new AEBridge({
    dir: process.env.AE_MCP_BRIDGE_DIR || DEFAULT_BRIDGE_DIR,
    timeoutMs: Number(process.env.AE_MCP_TIMEOUT_MS) || 30000,
  }),
  brand = loadBrand(),
  allowRawScript = process.env.AE_MCP_ALLOW_RAW_SCRIPT === '1',
  auditLog = process.env.AE_MCP_AUDIT_LOG,
} = {}) {
  const server = new McpServer({ name: 'aftereffects-mcp', version: '1.1.0' });

  const comp = z.union([z.string(), z.number().int()]).optional()
    .describe('Composition name or numeric id. Omit to use the active composition.');
  const layer = z.union([z.string(), z.number().int()])
    .describe('Layer name or 1-based layer index.');
  const color = z.union([z.string(), z.array(z.number()).length(3)])
    .describe(`"#RRGGBB", [r,g,b] in 0–1, or a brand colour name${Object.keys(brand.colors).length ? ` (${Object.keys(brand.colors).join(', ')})` : ''}.`);
  const vec = z.array(z.number()).min(2).max(3);
  const transform = {
    position: vec.optional().describe('[x, y] or [x, y, z] in comp pixels'),
    scale: vec.optional().describe('[x%, y%] e.g. [100, 100]'),
    rotation: z.number().optional().describe('Degrees'),
    opacity: z.number().min(0).max(100).optional(),
    anchorPoint: vec.optional(),
  };
  const property = z.string().describe(
    'Property path: "Position", "Transform/Opacity", "Effects/Gaussian Blur/Blurriness", "Text/Source Text". Display or match names.',
  );

  async function audit(command, args, outcome) {
    if (!auditLog) return;
    const line = JSON.stringify({ at: new Date().toISOString(), command, args, outcome });
    await appendFile(auditLog, line + '\n').catch(() => {});
  }

  // Every tool's schema and arg mapping, so `batch` can validate and map its steps the same way.
  const registry = new Map();

  // Registers a tool that forwards (optionally transformed) args to the AE panel.
  function tool(name, description, inputSchema, { map = (a) => a, timeoutMs, readOnly = false } = {}) {
    registry.set(name, { schema: z.object(inputSchema), map, readOnly });
    server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: readOnly } }, async (args) => {
      try {
        const payload = await map(args);
        const result = await bridge.send(name, payload, timeoutMs ? { timeoutMs } : undefined);
        if (!readOnly) await audit(name, payload, 'ok');
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        if (!readOnly) await audit(name, args, `error: ${err.message}`);
        return { isError: true, content: [{ type: 'text', text: err.message }] };
      }
    });
  }

  const colors = (a, ...keys) => {
    const out = { ...a };
    for (const k of keys) if (a[k] !== undefined) out[k] = resolveColor(brand, a[k]);
    return out;
  };

  // ---- inspection

  tool('ping', 'Check that After Effects and the AE-MCP-Bridge panel are reachable. Returns AE version and open project.', {}, { readOnly: true, timeoutMs: 5000 });

  tool('get_project_info', 'Summary of the open project: path, item counts, active comp, bit depth, render queue size.', {}, { readOnly: true });

  tool('list_project_items', 'List project panel items (compositions, footage, folders) with ids and basic settings.', {
    type: z.enum(['composition', 'footage', 'folder']).optional(),
  }, { readOnly: true });

  tool('get_composition', 'Get a composition\'s settings and every layer (type, timing, transform, effects, text).', { comp }, { readOnly: true });

  tool('inspect_layer', 'Dump a layer\'s full property tree (names, match names, values, keyframe counts, expressions). Use this to discover effect parameter names.', {
    comp, layer, depth: z.number().int().min(1).max(6).optional().describe('Tree depth, default 3'),
  }, { readOnly: true });

  // ---- compositions

  tool('create_composition', 'Create a new composition. Unspecified settings fall back to the company brand defaults.', {
    name: z.string(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    duration: z.number().positive().optional().describe('Seconds'),
    frameRate: z.number().positive().optional(),
    pixelAspect: z.number().positive().optional(),
    bgColor: color.optional(),
    open: z.boolean().optional().describe('Open in the viewer (default true)'),
  }, {
    map: (a) => {
      const d = { width: 1920, height: 1080, duration: 10, frameRate: 30, pixelAspect: 1, ...brand.defaults };
      return colors({ width: d.width, height: d.height, duration: d.duration, frameRate: d.frameRate, pixelAspect: d.pixelAspect, ...a }, 'bgColor');
    },
  });

  tool('set_comp_settings', 'Change a composition\'s name, size, duration, frame rate, background colour or work area.', {
    comp,
    name: z.string().optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    duration: z.number().positive().optional(),
    frameRate: z.number().positive().optional(),
    bgColor: color.optional(),
    workAreaStart: z.number().min(0).optional(),
    workAreaDuration: z.number().positive().optional(),
  }, { map: (a) => colors(a, 'bgColor') });

  tool('precompose', 'Precompose the given layers into a new composition.', {
    comp, layers: z.array(layer).min(1), name: z.string(),
    moveAttributes: z.boolean().optional().describe('Move all attributes into the new comp (default true)'),
  });

  tool('add_comp_to_comp', 'Nest one composition inside another as a layer.', { comp, source: z.union([z.string(), z.number().int()]), ...transform });

  // ---- layers

  tool('add_text_layer', 'Add a text layer. `font` accepts a brand font role ("heading", "body") or a PostScript font name.', {
    comp,
    text: z.string(),
    name: z.string().optional(),
    font: z.string().optional(),
    fontSize: z.number().positive().optional(),
    color: color.optional(),
    tracking: z.number().optional(),
    justification: z.enum(['left', 'center', 'right']).optional(),
    ...transform,
  }, {
    map: (a) => colors({ ...a, font: resolveFont(brand, a.font), color: a.color ?? (brand.colors.text ? 'text' : undefined) }, 'color'),
  });

  tool('add_solid_layer', 'Add a solid (or adjustment) layer. Size defaults to the comp size.', {
    comp,
    name: z.string().optional(),
    color: color.optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    adjustment: z.boolean().optional().describe('Make it an adjustment layer'),
    ...transform,
  }, { map: (a) => colors(a, 'color') });

  tool('add_shape_layer', 'Add a rectangle or ellipse shape layer with fill and/or stroke.', {
    comp,
    shape: z.enum(['rectangle', 'ellipse']),
    name: z.string().optional(),
    size: z.array(z.number().positive()).length(2).optional().describe('[width, height], default [400, 400]'),
    color: color.optional().describe('Fill colour'),
    strokeColor: color.optional(),
    strokeWidth: z.number().positive().optional(),
    roundness: z.number().min(0).optional().describe('Rectangle corner radius'),
    ...transform,
  }, { map: (a) => colors(a, 'color', 'strokeColor') });

  tool('add_null_layer', 'Add a null object (handy as an animation parent).', { comp, name: z.string().optional(), ...transform });

  tool('set_layer_properties', 'Rename, retime, parent, toggle or transform a layer. Transform values are set at the current time when the property is keyframed.', {
    comp, layer,
    name: z.string().optional(),
    enabled: z.boolean().optional(),
    threeD: z.boolean().optional(),
    startTime: z.number().optional(),
    inPoint: z.number().optional(),
    outPoint: z.number().optional(),
    parent: z.union([z.string(), z.number().int(), z.null()]).optional().describe('Parent layer, or null to unparent'),
    ...transform,
  });

  tool('set_property', 'Set any property by path (e.g. an effect parameter). For keyframed properties pass `time`.', {
    comp, layer, property,
    value: z.any().describe('Number, array, boolean or string matching the property type'),
    time: z.number().optional(),
  });

  tool('set_keyframes', 'Animate a property with keyframes. Easing: "ease" (default, easy-ease), "ease_strong", "linear" or "hold".', {
    comp, layer, property,
    keyframes: z.array(z.object({
      time: z.number().min(0).describe('Seconds'),
      value: z.any(),
      easing: z.enum(['ease', 'ease_strong', 'linear', 'hold']).optional(),
    })).min(1),
    easing: z.enum(['ease', 'ease_strong', 'linear', 'hold']).optional().describe('Default easing for all keys'),
    replace: z.boolean().optional().describe('Remove existing keyframes first'),
  });

  tool('apply_expression', 'Set an expression on a property (empty string removes it). Returns any expression error AE reports.', {
    comp, layer, property, expression: z.string(),
  });

  tool('apply_effect', 'Add an effect to a layer and optionally set its parameters by name, e.g. {"Blurriness": 20}.', {
    comp, layer,
    effect: z.string().describe('Display name ("Gaussian Blur") or match name ("ADBE Gaussian Blur 2")'),
    name: z.string().optional().describe('Rename the effect instance'),
    properties: z.record(z.any()).optional(),
  });

  tool('duplicate_layer', 'Duplicate a layer.', { comp, layer, name: z.string().optional() });

  tool('delete_layer', 'Delete a layer. Undoable in AE with Ctrl/Cmd+Z.', { comp, layer });

  // ---- footage, project, render

  tool('import_file', 'Import footage, images, audio or an AE/PSD/AI file from disk, optionally adding it to a comp.', {
    path: z.string().describe('Absolute path on the machine running After Effects'),
    name: z.string().optional(),
    sequence: z.boolean().optional().describe('Import as an image sequence'),
    addToComp: z.union([z.string(), z.number().int()]).optional(),
  });

  // --- Music sync (e.g. tracks downloaded from Suno as WAV/MP3) ---

  tool('add_music', 'Import a song or audio file and add it to a comp. By default the comp (and its work area) is resized to end when the song ends. Pass newComp to create a brand-default comp sized to the song instead.', {
    path: z.string().describe('Absolute path to a WAV/MP3/AIFF/M4A on the machine running After Effects'),
    comp,
    newComp: z.string().optional().describe('Create a new comp with this name (brand defaults) instead of using an existing one'),
    name: z.string().optional().describe('Layer name (defaults to the file name)'),
    startTime: z.number().min(0).optional().describe('Seconds into the comp where the song starts (default 0)'),
    fitComp: z.boolean().optional().describe('Set comp duration and work area to end with the song (default true)'),
    volume: z.number().max(24).optional().describe('Audio level in dB (0 = unchanged, -6 = half as loud)'),
  }, {
    map: (a) => {
      if (!a.newComp) return a;
      const d = { width: 1920, height: 1080, frameRate: 30, pixelAspect: 1, ...brand.defaults };
      return { ...a, newComp: { name: a.newComp, width: d.width, height: d.height, frameRate: d.frameRate, pixelAspect: d.pixelAspect } };
    },
  });

  tool('audio_to_keyframes', 'Run AE\'s "Convert Audio to Keyframes" on an audio layer. Creates a null whose "Both Channels" slider follows the loudness, and returns its peak value and the beat times (loud peaks). Optionally drive another layer\'s property from it, e.g. make a logo\'s Scale pulse with the beat.', {
    comp,
    layer: layer.describe('The audio layer'),
    name: z.string().optional().describe('Name for the amplitude null (default "<audio layer> Amplitude")'),
    peakThreshold: z.number().min(0).max(1).optional().describe('A beat must reach this fraction of the loudest moment (default 0.6)'),
    minBeatGap: z.number().min(0).optional().describe('Seconds between reported beats at least (default 0.25)'),
    maxBeats: z.number().int().positive().max(2000).optional().describe('Most beat times to return (default 200)'),
    markBeats: z.boolean().optional().describe('Also put a "beat" marker on the amplitude null at every beat'),
    link: z.object({
      layer: layer.describe('Layer to animate'),
      property: z.string().describe('Property to drive, e.g. "Scale", "Opacity", "Rotation" or "Effects/Glow/Glow Intensity"'),
      from: z.number().describe('Value when silent'),
      to: z.number().describe('Value at the loudest moment'),
    }).optional().describe('Drive a property with an expression; every dimension of the property gets the same value'),
  }, { timeoutMs: 120000 });

  tool('add_markers', 'Add markers at given times, for song sections (intro, verse, chorus, drop) or cue points. Comp markers by default, or layer markers if layer is given. Returns every marker now present.', {
    comp,
    layer: layer.optional().describe('Put the markers on this layer instead of the comp'),
    markers: z.array(z.object({
      time: z.number().min(0).describe('Seconds'),
      comment: z.string().optional().describe('Text shown on the marker, e.g. "Chorus"'),
      duration: z.number().min(0).optional().describe('Seconds the marker spans (e.g. the length of the chorus)'),
      label: z.number().int().min(0).max(16).optional().describe('AE label colour index'),
    })).min(1),
    replace: z.boolean().optional().describe('Remove existing markers first'),
  });

  // ---- faster, smarter editing

  const motion = { duration: 0.5, easing: 'ease_strong', stagger: 0.1, ...brand.motion };
  const easing = z.enum(['ease', 'ease_strong', 'linear', 'hold']);

  tool('animate', `Animate layers in or out with a ready-made motion preset, keyframed from each layer's current look (so it ends, or starts, exactly where the layer is now). Give several layers to stagger them, or pass \`times\` (e.g. beat times from audio_to_keyframes) to start each one on a beat. With one layer and several times, "pulse" and other presets repeat on that layer at every time. Presets: fade_in, fade_out, slide_in, slide_out, pop_in, pop_out, scale_in, scale_out, blur_in, blur_out, spin_in, pulse.`, {
    comp,
    layers: z.array(layer).min(1).describe('Layers to animate, in the order they should move'),
    preset: z.enum(['fade_in', 'fade_out', 'slide_in', 'slide_out', 'pop_in', 'pop_out', 'scale_in', 'scale_out', 'blur_in', 'blur_out', 'spin_in', 'pulse']),
    time: z.number().min(0).optional().describe('Start time in seconds. Default: each layer\'s in point (or, for *_out presets, its out point minus the duration)'),
    times: z.array(z.number().min(0)).min(1).optional().describe('Start time per layer (or, with one layer, every time to repeat it). Overrides time and stagger'),
    duration: z.number().positive().optional().describe(`Seconds per move (brand default ${motion.duration})`),
    stagger: z.number().min(0).optional().describe(`Seconds between one layer and the next (brand default ${motion.stagger})`),
    easing: easing.optional().describe(`Brand default "${motion.easing}"`),
    direction: z.enum(['left', 'right', 'up', 'down']).optional().describe('slide_in: the side it enters from (default left). slide_out: the side it leaves towards (default right)'),
    distance: z.number().positive().optional().describe('slide_*: pixels to travel (default 15% of the comp width or height)'),
    amount: z.number().positive().optional().describe('pulse: peak scale in % of the current scale (default 115); blur_*: blurriness (default 40)'),
    replace: z.boolean().optional().describe('Remove existing keyframes on the properties this preset animates first'),
  }, {
    map: (a) => ({ duration: motion.duration, stagger: motion.stagger, easing: motion.easing, ...a }),
  });

  tool('add_captions', 'Turn an SRT or WebVTT subtitle file into an on-brand caption layer: one text layer whose Source Text changes at every cue. Pass the subtitle text, a path to the file, or the cues themselves.', {
    comp,
    srt: z.string().optional().describe('SRT or WebVTT text'),
    path: z.string().optional().describe('Path to an .srt or .vtt file on the machine running this MCP server'),
    cues: z.array(z.object({ start: z.number().min(0), end: z.number().min(0), text: z.string() })).optional(),
    offset: z.number().optional().describe('Seconds added to every cue (e.g. when the video starts later in the comp)'),
    name: z.string().optional().describe('Layer name (default "Captions")'),
    font: z.string().optional().describe('Brand font role or PostScript name (default brand body font)'),
    fontSize: z.number().positive().optional().describe('Default 4.5% of the comp height'),
    color: color.optional().describe('Default brand "text" colour, else white'),
    position: vec.optional().describe('Default centred, 85% of the way down'),
    maxCharsPerLine: z.number().int().positive().optional().describe('Re-wrap each caption to this many characters per line'),
    uppercase: z.boolean().optional(),
  }, {
    map: async (a) => {
      let cues = a.cues;
      if (!cues) {
        const text = a.srt ?? (a.path ? await readFile(a.path, 'utf8') : undefined);
        if (text === undefined) throw new Error('Pass srt, path or cues.');
        cues = parseSubtitles(text);
      }
      const offset = a.offset || 0;
      cues = cues.map((c) => {
        let t = wrapCaption(c.text, a.maxCharsPerLine);
        if (a.uppercase) t = t.toUpperCase();
        return { start: Math.max(0, c.start + offset), end: Math.max(0, c.end + offset), text: t };
      });
      const out = { comp: a.comp, cues, name: a.name, fontSize: a.fontSize, position: a.position, font: resolveFont(brand, a.font) };
      const c = a.color ?? (brand.colors.text ? 'text' : undefined);
      out.color = c === undefined ? [1, 1, 1] : resolveColor(brand, c);
      return out;
    },
  });

  const FORMATS = { '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350], '16:9': [1920, 1080], '4:3': [1440, 1080] };
  tool('make_variants', `Make social versions of a comp in other shapes (${Object.keys(FORMATS).join(', ')} or any size). Each variant is a new comp with the original nested inside, scaled to fill the frame (or fit inside it), so edits to the original show up in every version. Optionally queues them all for render.`, {
    comp,
    formats: z.array(z.union([z.enum(Object.keys(FORMATS)), z.object({ name: z.string().optional(), width: z.number().int().positive(), height: z.number().int().positive() })]))
      .min(1).optional().describe('Default ["9:16", "1:1", "16:9"], skipping the original\'s own size'),
    fit: z.enum(['fill', 'fit']).optional().describe('"fill" (default) crops to cover the frame; "fit" shows everything, with bars'),
    background: color.optional().describe('Colour behind the nested comp (visible with fit)'),
    addToRenderQueue: z.boolean().optional(),
    outputFolder: z.string().optional().describe('With addToRenderQueue: folder for the rendered files, named after each variant'),
  }, {
    map: (a) => ({
      ...colors(a, 'background'),
      formats: (a.formats || ['9:16', '1:1', '16:9']).map((f) => (typeof f === 'string' ? { name: f.replace(':', 'x'), width: FORMATS[f][0], height: FORMATS[f][1] } : f)),
      skipSameSize: !a.formats,
    }),
  });

  const NOT_IN_BATCH = new Set(['batch', 'render', 'open_project', 'run_script', 'ping']);
  tool('batch', 'Run several tools in one go: one round trip to After Effects and ONE undo step (Ctrl/Cmd+Z undoes the whole batch). Much faster for building a scene. Steps run in order and stop at the first error, which reports the step number; earlier steps stay done. Each step is { tool, args } with the same args that tool takes. Not allowed inside a batch: ' + [...NOT_IN_BATCH].join(', ') + '.', {
    steps: z.array(z.object({ tool: z.string(), args: z.record(z.any()).optional() })).min(1).max(200),
    undoName: z.string().optional().describe('Name shown in Edit > Undo (default "MCP: batch")'),
  }, {
    timeoutMs: 180000,
    map: async (a) => {
      const steps = [];
      for (const [i, step] of a.steps.entries()) {
        const where = `Step ${i + 1} (${step.tool})`;
        const entry = registry.get(step.tool);
        if (!entry) throw new Error(`${where}: unknown tool`);
        if (NOT_IN_BATCH.has(step.tool)) throw new Error(`${where}: not allowed inside batch; call it on its own`);
        const parsed = entry.schema.safeParse(step.args || {});
        if (!parsed.success) throw new Error(`${where}: ${parsed.error.issues.map((x) => `${x.path.join('.') || 'args'}: ${x.message}`).join('; ')}`);
        let args;
        try { args = await entry.map(parsed.data); } catch (err) { throw new Error(`${where}: ${err.message}`); }
        steps.push({ command: step.tool, args });
      }
      return { steps, undoName: a.undoName };
    },
  });

  tool('add_to_render_queue', 'Queue a composition for render. Returns the available template names.', {
    comp,
    outputPath: z.string().optional().describe('Absolute output file path'),
    outputModuleTemplate: z.string().optional().describe('e.g. "H.264 - Match Render Settings - 15 Mbps"'),
    renderSettingsTemplate: z.string().optional().describe('e.g. "Best Settings"'),
  });

  tool('render', 'Render everything in the render queue. Blocks After Effects until finished.', {}, {
    timeoutMs: Number(process.env.AE_MCP_RENDER_TIMEOUT_MS) || 60 * 60 * 1000,
  });

  tool('save_project', 'Save the project, or save it to a new path.', { path: z.string().optional() });

  tool('open_project', 'Open an .aep project. Refuses if the current project has unsaved changes unless discardChanges is true.', {
    path: z.string(), discardChanges: z.boolean().optional(),
  }, { timeoutMs: 120000 });

  if (allowRawScript) {
    tool('run_script', 'Run arbitrary ExtendScript in After Effects and return its `return` value. A `Json` helper (stringify/parse) is in scope. Also requires "Allow raw ExtendScript" in the AE panel.', {
      code: z.string().describe('Function body, e.g. "return app.project.numItems;"'),
    });
  }

  server.registerResource('brand-kit', 'brand://kit', {
    description: `${brand.name} brand colours, fonts and comp defaults used by the After Effects tools`,
    mimeType: 'application/json',
  }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(brand, null, 2) }] }));

  return server;
}
