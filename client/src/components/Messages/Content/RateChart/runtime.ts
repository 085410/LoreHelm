import * as echarts from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { LabelLayout, LegacyGridContainLabel } from 'echarts/features';
import { BarChart, PieChart, LineChart, ScatterChart, RadarChart } from 'echarts/charts';
import {
  AriaComponent,
  GridComponent,
  PolarComponent,
  RadarComponent,
  GraphicComponent,
  LegendComponent,
  TooltipComponent,
} from 'echarts/components';

echarts.use([
  BarChart,
  PieChart,
  LineChart,
  ScatterChart,
  RadarChart,
  AriaComponent,
  GridComponent,
  PolarComponent,
  RadarComponent,
  GraphicComponent,
  LegendComponent,
  TooltipComponent,
  CanvasRenderer,
  LabelLayout,
  LegacyGridContainLabel,
]);

export default echarts;
