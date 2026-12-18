import {
  checkContextCoverage,
  checkContextSelection,
  explicitTaskTargets,
  taskScope,
} from '../runtime/coverage';

const dimensions = [
  {
    key: 'region',
    name: '业务地区',
    values: [
      { key: 'hn', name: '湖南' },
      { key: 'hb', name: '湖北' },
      { key: 'xj', name: '新疆' },
    ],
  },
];

test('missing a second explicit catalog target is diagnosed without activating a third', () => {
  expect(
    checkContextCoverage(
      '比较湖南和湖北空气质量',
      dimensions,
      new Map([['region', new Set(['hn'])]]),
    ),
  ).toEqual({
    status: 'MISSING',
    missing: [{ dimensionKey: 'region', valueKey: 'hb' }],
    unresolvedTargetCount: 0,
  });
  expect(
    checkContextCoverage(
      '比较湖南和湖北空气质量',
      dimensions,
      new Map([['region', new Set(['hn', 'hb'])]]),
    ),
  ).toMatchObject({ status: 'COVERED', missing: [] });
});

test('city targets remain unresolved rather than inferring hardcoded province membership', () => {
  expect(explicitTaskTargets('查询下武汉市和长沙市的空气质量')).toEqual(['武汉市', '长沙市']);
  expect(
    checkContextCoverage(
      '查询下武汉市和长沙市的空气质量',
      dimensions,
      new Map([['region', new Set(['hn'])]]),
    ),
  ).toMatchObject({ status: 'UNVERIFIED', unresolvedTargetCount: 2 });
});

test('an unrelated or explicitly excluded third region never becomes an accepted context', () => {
  expect(
    checkContextCoverage(
      '比较湖南和湖北，不要查询新疆',
      dimensions,
      new Map([['region', new Set(['hn', 'hb'])]]),
    ),
  ).toMatchObject({ status: 'COVERED', missing: [] });
  expect(
    checkContextCoverage(
      '比较湖南和湖北',
      dimensions,
      new Map([['region', new Set(['hn', 'hb', 'xj'])]]),
    ),
  ).toMatchObject({ status: 'MISSING', unexpected: [{ dimensionKey: 'region', valueKey: 'xj' }] });
});

test('matching catalog city labels can be covered without extending the legal options', () => {
  const cities = [
    {
      key: 'city',
      name: '城市',
      values: [
        { key: 'wh', name: '武汉' },
        { key: 'cs', name: '长沙' },
      ],
    },
  ];
  expect(
    checkContextCoverage('查询武汉市与长沙市', cities, new Map([['city', new Set(['wh', 'cs'])]])),
  ).toMatchObject({ status: 'COVERED', missing: [] });
});

test.each([
  ['分析长沙', ['长沙']],
  ['只分析长沙，不查询其他城市', ['长沙']],
  ['分析株洲、湘潭，不要查询其他城市', ['株洲', '湘潭']],
  ['仅查询长沙和株洲', ['长沙', '株洲']],
  ['无需分析其他城市', []],
  ['不查询其他城市', []],
  ['不要查询其他城市', []],
  ['除长沙外不查其他城市', ['长沙']],
  ['仅分析长沙', ['长沙']],
  ['只查询株洲和湘潭', ['株洲', '湘潭']],
  ['不扩展到其他地区', []],
  ['分析长沙但不要查询株洲', ['长沙']],
  ['只分析长沙而不查询其他城市', ['长沙']],
  ['除了长沙以外不查询其他城市', ['长沙']],
  ['请勿查询株洲市', []],
  ['分析湘潭市、株洲市，不要查询其他城市、热点汇总或历史同期', ['湘潭市', '株洲市']],
])('positive targets exclude negative scope in %s', (task, expected) => {
  expect(explicitTaskTargets(task)).toEqual(expected);
});

test('exclusions are retained as task constraints without becoming positive targets', () => {
  expect(taskScope('只分析长沙，不查询其他城市')).toEqual({
    positiveTargets: ['长沙'],
    negativeConstraints: ['不查询其他城市'],
  });
  expect(
    checkContextSelection('无需分析新疆', dimensions, new Map([['region', new Set(['xj'])]])),
  ).toEqual({
    missing: [],
    unexpected: [{ dimensionKey: 'region', valueKey: 'xj' }],
  });
});
