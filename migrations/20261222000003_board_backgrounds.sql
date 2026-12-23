-- Trello Craft — Phase 1B update: professional board backgrounds (ADR-0018).
--
-- Forward-only and additive. The set of allowed background identifiers only
-- grows: the eight Phase 1B values stay valid, so no existing board is
-- rewritten. New boards default to 'nordic-blue'. The list must match
-- tc-core `BOARD_BACKGROUNDS` and web/src/lib/backgrounds.ts (tests check both).

alter table boards drop constraint boards_background_check;

alter table boards add constraint boards_background_check check (background in (
    -- Professional solid colours
    'midnight-navy', 'graphite', 'slate-blue', 'ocean-teal',
    'forest-green', 'deep-burgundy', 'warm-sand', 'soft-ivory',
    -- Modern gradients
    'ocean-horizon', 'nordic-blue', 'emerald-depth', 'sunset-glow',
    'royal-indigo', 'arctic-mist', 'violet-dusk', 'copper-horizon',
    -- Minimal abstract backgrounds
    'quiet-geometry', 'soft-mesh', 'contour-waves', 'dot-grid',
    'blueprint', 'flowing-lines', 'layered-shapes', 'linen',
    -- Classic (Phase 1B palette, kept for compatibility)
    'indigo', 'moss', 'amber', 'plum', 'teal', 'rose', 'slate', 'sky'
));

alter table boards alter column background set default 'nordic-blue';
