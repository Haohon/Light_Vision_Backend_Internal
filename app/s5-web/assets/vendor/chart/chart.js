(function () {
  if (typeof window === "undefined" || window.Chart) return;

  function toCanvas(item) {
    if (!item) return null;
    return item.canvas || item;
  }

  function numberValue(value) {
    var number = Number(value);
    return Number.isFinite(number) ? number : 0;
  }

  function colorFor(dataset, index) {
    var color = dataset.backgroundColor || dataset.borderColor || "#2563eb";
    if (Array.isArray(color)) return color[index % color.length];
    return color;
  }

  function resizeCanvas(canvas) {
    var rect = canvas.getBoundingClientRect();
    var width = Math.max(240, Math.floor(rect.width || canvas.clientWidth || canvas.width || 320));
    var height = Math.max(160, Math.floor(rect.height || canvas.clientHeight || canvas.height || 220));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    return { width: width, height: height };
  }

  function drawAxes(ctx, width, height, padding) {
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padding, padding);
    ctx.lineTo(padding, height - padding);
    ctx.lineTo(width - padding, height - padding);
    ctx.stroke();
  }

  function drawLabel(ctx, label, x, y) {
    if (!label) return;
    ctx.fillStyle = "#64748b";
    ctx.font = "11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(String(label), x, y);
  }

  function allValues(datasets) {
    return datasets.reduce(function (values, dataset) {
      return values.concat((dataset.data || []).map(numberValue));
    }, []);
  }

  function drawLine(ctx, chart, width, height, padding) {
    var labels = chart.data.labels || [];
    var datasets = chart.data.datasets || [];
    var values = allValues(datasets);
    var min = Math.min(0, values.length ? Math.min.apply(null, values) : 0);
    var max = Math.max(1, values.length ? Math.max.apply(null, values) : 1);
    var innerWidth = width - padding * 2;
    var innerHeight = height - padding * 2;

    drawAxes(ctx, width, height, padding);

    datasets.forEach(function (dataset, datasetIndex) {
      var data = (dataset.data || []).map(numberValue);
      var lastY = null;
      if (!data.length) return;

      ctx.strokeStyle = dataset.borderColor || colorFor(dataset, datasetIndex);
      ctx.lineWidth = 2;
      ctx.beginPath();

      data.forEach(function (value, index) {
        var x = padding + (data.length === 1 ? innerWidth / 2 : (index / (data.length - 1)) * innerWidth);
        var y = height - padding - ((value - min) / (max - min || 1)) * innerHeight;

        if (index === 0) {
          ctx.moveTo(x, y);
        } else if (dataset.stepped) {
          ctx.lineTo(x, lastY);
          ctx.lineTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }

        lastY = y;
      });

      ctx.stroke();
    });

    drawLabel(ctx, labels[0], padding, height - 8);
    drawLabel(ctx, labels[labels.length - 1], width - padding, height - 8);
  }

  function drawBar(ctx, chart, width, height, padding) {
    var labels = chart.data.labels || [];
    var dataset = (chart.data.datasets || [])[0] || { data: [] };
    var data = (dataset.data || []).map(numberValue);
    var max = Math.max(1, data.length ? Math.max.apply(null, data) : 1);
    var innerWidth = width - padding * 2;
    var innerHeight = height - padding * 2;
    var gap = 10;
    var barWidth = Math.max(8, (innerWidth - gap * Math.max(0, data.length - 1)) / Math.max(1, data.length));

    drawAxes(ctx, width, height, padding);

    data.forEach(function (value, index) {
      var barHeight = (value / max) * innerHeight;
      var x = padding + index * (barWidth + gap);
      var y = height - padding - barHeight;
      ctx.fillStyle = colorFor(dataset, index);
      ctx.fillRect(x, y, barWidth, barHeight);
    });

    if (labels.length) {
      drawLabel(ctx, labels[0], padding + barWidth / 2, height - 8);
      drawLabel(ctx, labels[labels.length - 1], width - padding - barWidth / 2, height - 8);
    }
  }

  function drawDoughnut(ctx, chart, width, height) {
    var dataset = (chart.data.datasets || [])[0] || { data: [] };
    var data = (dataset.data || []).map(numberValue);
    var total = data.reduce(function (sum, value) { return sum + Math.max(0, value); }, 0) || 1;
    var cx = width / 2;
    var cy = height / 2;
    var radius = Math.max(20, Math.min(width, height) * 0.35);
    var inner = radius * 0.62;
    var start = -Math.PI / 2;

    data.forEach(function (value, index) {
      var slice = (Math.max(0, value) / total) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius, start, start + slice);
      ctx.closePath();
      ctx.fillStyle = colorFor(dataset, index);
      ctx.fill();
      start += slice;
    });

    ctx.globalCompositeOperation = "destination-out";
    ctx.beginPath();
    ctx.arc(cx, cy, inner, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalCompositeOperation = "source-over";
  }

  function Chart(item, config) {
    this.canvas = toCanvas(item);
    this.ctx = this.canvas ? this.canvas.getContext("2d") : null;
    this.config = config || {};
    this.type = this.config.type || "line";
    this.data = this.config.data || { labels: [], datasets: [] };
    this.options = this.config.options || {};
    this.update();
  }

  Chart.prototype.update = function () {
    if (!this.ctx || !this.canvas) return;
    var size = resizeCanvas(this.canvas);
    this.ctx.clearRect(0, 0, size.width, size.height);

    if (this.type === "doughnut") {
      drawDoughnut(this.ctx, this, size.width, size.height);
    } else if (this.type === "bar") {
      drawBar(this.ctx, this, size.width, size.height, 28);
    } else {
      drawLine(this.ctx, this, size.width, size.height, 28);
    }
  };

  Chart.prototype.destroy = function () {
    if (!this.ctx || !this.canvas) return;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  };

  Chart.defaults = {};
  Chart.register = function () {};

  window.Chart = Chart;
})();
