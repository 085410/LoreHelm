## 数据与口径

以下三个雷达图由固定的合成数据生成，用于核对导出、换页及结构化图表。所有数值均为演示分数。

|组别|样本数|
|---|---:|
|A|12|
|B|12|

## 演示组 A 与基准

```ratechart
{"type": "radar", "title": "演示组 A 与基准", "basis": "合成样本，所有维度采用 0 至 10 分。", "indicators": [{"name": "指标 1", "unit": "分", "max": 10}, {"name": "指标 2", "unit": "分", "max": 10}, {"name": "指标 3", "unit": "分", "max": 10}, {"name": "指标 4", "unit": "分", "max": 10}, {"name": "指标 5", "unit": "分", "max": 10}], "series": [{"name": "A 组", "role": "observation", "data": [4, 5, 6, 7, 5]}, {"name": "参考值", "role": "reference", "data": [5, 5, 5, 5, 5]}]}
```

## 演示组 B 与基准

```ratechart
{"type": "radar", "title": "演示组 B 与基准", "basis": "合成样本，所有维度采用 0 至 10 分。", "indicators": [{"name": "指标 1", "unit": "分", "max": 10}, {"name": "指标 2", "unit": "分", "max": 10}, {"name": "指标 3", "unit": "分", "max": 10}, {"name": "指标 4", "unit": "分", "max": 10}, {"name": "指标 5", "unit": "分", "max": 10}], "series": [{"name": "B 组", "role": "observation", "data": [3, 8, 7, 4, 6]}, {"name": "参考值", "role": "reference", "data": [5, 5, 5, 5, 5]}]}
```

## 两组分数对照

```ratechart
{"type": "radar", "title": "两组分数对照", "basis": "合成样本，所有维度采用 0 至 10 分。", "indicators": [{"name": "指标 1", "unit": "分", "max": 10}, {"name": "指标 2", "unit": "分", "max": 10}, {"name": "指标 3", "unit": "分", "max": 10}, {"name": "指标 4", "unit": "分", "max": 10}, {"name": "指标 5", "unit": "分", "max": 10}, {"name": "指标 6", "unit": "分", "max": 10}], "series": [{"name": "A 组", "role": "observation", "data": [3, 6, null, 5, 8, 4]}, {"name": "B 组", "role": "observation", "data": [5, 4, 7, 2, 4, 6]}]}
```

|指标|有效样本|
|---|---:|
|A 组|5|
|B 组|6|

## 方法与边界

不能认定缺失项为零。合成数据只用于界面测试，不涉及实际站点或客户记录。
