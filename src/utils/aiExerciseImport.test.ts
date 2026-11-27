import { describe, expect, it } from 'vitest';
import { parseAndNormalizeAiExerciseJson } from './aiExerciseImport';
import { buildTacticBoardPreset } from './tacticPresets';

describe('aiExerciseImport & tacticPresets', () => {
  it('parses a single exercise wrapped in markdown code fences and normalizes tactic board coordinates', () => {
    const raw = `\`\`\`json
    {
      "title": "Kreuzen RM-RL mit Kreisanspiel",
      "default_duration_min": 20,
      "min_players": 6,
      "max_players": 12,
      "goalkeepers": 1,
      "categories": {
        "phases": ["GROUND_EXERCISE"],
        "focus": ["OFFENSE_GROUP"],
        "level": "ADVANCED"
      },
      "materials": [{ "type": "BALL", "quantity": 5 }],
      "setup_description": "Halbfeld",
      "flow_description": "RM zieht an und kreuzt für RL.",
      "coaching_points": "Tiefgang beachten",
      "tactic_board_data": {
        "nodes": [
          { "id": "n1", "type": "OFFENSE_PLAYER", "label": "RM", "x": 0.5, "y": 0.5, "hasBall": true }
        ],
        "paths": [
          { "id": "p1", "type": "RUN_PATH", "points": [{ "x": 0.5, "y": 0.5 }, { "x": 0.35, "y": 0.4 }] }
        ]
      }
    }
    \`\`\``;

    const result = parseAndNormalizeAiExerciseJson(raw, 'club-1', 'CLUB');
    expect(result).toHaveLength(1);
    expect(result[0].title).toBe('Kreuzen RM-RL mit Kreisanspiel');
    expect(result[0].categories.age_groups).toEqual([
      'D_YOUTH',
      'C_YOUTH',
      'B_YOUTH',
      'A_YOUTH',
      'ADULTS'
    ]);
    expect(result[0].tactic_board_data?.nodes).toHaveLength(1);
    expect(result[0].tactic_board_data?.paths[0].stepNumber).toBe(1);
  });

  it('preserves explicit age_groups (e.g. specific E-Jugend 3:3) and filters invalid values', () => {
    const raw = JSON.stringify({
      title: '3:3-Spielform E-Jugend',
      categories: {
        phases: ['SMALL_GAME'],
        focus: ['OFFENSE_GROUP'],
        level: 'BASIC',
        age_groups: ['E_YOUTH', 'INVALID_VALUE']
      }
    });

    const result = parseAndNormalizeAiExerciseJson(raw, 'club-1', 'CLUB');
    expect(result).toHaveLength(1);
    expect(result[0].categories.age_groups).toEqual(['E_YOUTH']);
  });

  it('builds complete handball tactic presets (e.g., 6:0 vs 3:3 and 3:2:1 defense)', () => {
    const board60 = buildTacticBoardPreset('COMBINED_6_0_VS_3_3');
    // 7 defense (incl. TW) + 6 offense = 13 nodes
    expect(board60.nodes).toHaveLength(13);

    const boardTriangle = buildTacticBoardPreset('OFFENSE_BACKCOURT_TRIANGLE');
    const rlNode = boardTriangle.nodes.find((n) => n.label === 'RL');
    expect(rlNode?.isQueue).toBe(true);
    expect(rlNode?.queueCount).toBe(3);
  });

  it('normalizes v2 zones, controlPoint, and auto-generates animation keyframes when requested', () => {
    const raw = JSON.stringify({
      title: 'Bogenlauf mit Zielzone',
      tactic_board_data: {
        nodes: [
          { id: 'rl', type: 'OFFENSE_PLAYER', label: 'RL', x: 0.24, y: 0.48, hasBall: true }
        ],
        paths: [
          {
            id: 'p1',
            type: 'RUN_PATH',
            stepNumber: 1,
            fromNodeId: 'rl',
            points: [{ x: 0.24, y: 0.48 }, { x: 0.45, y: 0.35 }],
            controlPoint: { x: 0.22, y: 0.32 }
          }
        ],
        zones: [
          { id: 'z1', shape: 'ELLIPSE', x: 0.45, y: 0.3, width: 0.2, height: 0.15, color: '#22c55e', label: 'Ziel' }
        ]
      }
    });

    const result = parseAndNormalizeAiExerciseJson(raw, 'club-1', 'CLUB', undefined, true);
    const board = result[0].tactic_board_data;
    expect(board?.version).toBe(2);
    expect(board?.zones).toHaveLength(1);
    expect(board?.paths[0].controlPoint).toEqual({ x: 0.22, y: 0.32 });
    expect(board?.keyframes?.length).toBeGreaterThanOrEqual(2);
  });

  it('normalizes multi-ball fields (ballCount, path.ballId, keyframe.balls) and upgrades to v2', () => {
    const raw = JSON.stringify({
      title: 'Nachwurf mit zwei Bällen',
      tactic_board_data: {
        nodes: [
          { id: 'coach', type: 'COACH_FEEDER', label: 'T', x: 0.5, y: 0.7, ballCount: 2 },
          { id: 'rl', type: 'OFFENSE_PLAYER', label: 'RL', x: 0.25, y: 0.45 },
          { id: 'rr', type: 'OFFENSE_PLAYER', label: 'RR', x: 0.75, y: 0.45 }
        ],
        paths: [
          {
            id: 'p1',
            type: 'PASS_PATH',
            stepNumber: 1,
            ballId: 'ball-1',
            fromNodeId: 'coach',
            toNodeId: 'rl',
            points: [{ x: 0.5, y: 0.7 }, { x: 0.25, y: 0.45 }]
          }
        ],
        keyframes: [
          {
            id: 'kf-0',
            index: 0,
            durationMs: 900,
            nodeStates: {
              coach: { x: 0.5, y: 0.7, hasBall: true },
              rl: { x: 0.25, y: 0.45, hasBall: false },
              rr: { x: 0.75, y: 0.45, hasBall: false }
            },
            balls: [
              { id: 'ball-1', holderNodeId: 'coach', label: '1' },
              { id: 'ball-2', x: 0.99, y: 0.01, color: '#38bdf8', label: '234', visible: true }
            ]
          }
        ]
      }
    });

    const result = parseAndNormalizeAiExerciseJson(raw, 'club-1', 'CLUB');
    const board = result[0].tactic_board_data;
    expect(board?.version).toBe(2);
    expect(board?.nodes[0].hasBall).toBe(true);
    expect(board?.nodes[0].ballCount).toBe(2);
    expect(board?.paths[0].ballId).toBe('ball-1');
    expect(board?.keyframes?.[0].balls).toHaveLength(2);
    expect(board?.keyframes?.[0].balls?.[1]).toEqual({
      id: 'ball-2',
      holderNodeId: undefined,
      x: 0.96,
      y: 0.04,
      visible: true,
      color: '#38bdf8',
      label: '23'
    });
  });
});
