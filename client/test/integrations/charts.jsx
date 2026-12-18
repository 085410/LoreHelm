import * as echarts from 'echarts';
window.__renderIntegrationCharts = async (blocks) => {
  for (const block of blocks.filter((entry) => entry.type === 'chart')) {
    const card = document.createElement('section');
    const title = document.createElement('h3');
    title.textContent = block.title;
    title.style.cssText = 'margin:0 0 8px;font-size:16px;color:#203350';
    const plot = document.createElement('div');
    plot.style.height = '380px';
    const basis = document.createElement('p');
    basis.textContent = block.spec.basis || '';
    card.append(title, plot, basis);
    document.getElementById('charts').append(card);
    const chart = echarts.init(plot, null, { renderer: 'svg' });
    chart.setOption({ ...block.option, animation: false });
  }
};
