import createPlotlyComponent from "react-plotly.js/factory";
import type { Data, Layout, PlotMouseEvent } from "plotly.js";
import plotly from "plotly.js-basic-dist-min";

const Plot = createPlotlyComponent(plotly);

export const plotTheme: Partial<Layout> = {
  autosize: true,
  paper_bgcolor: "rgba(0,0,0,0)",
  plot_bgcolor: "rgba(0,0,0,0)",
  font: { family: "JetBrains Mono, Consolas, monospace", size: 10, color: "#b2bbc6" },
  margin: { t: 12, r: 12, b: 34, l: 42 },
  hovermode: "x unified",
  hoverlabel: { bgcolor: "#15191f", bordercolor: "#3a424e", font: { color: "#f0f3f6", family: "JetBrains Mono, monospace" } },
  xaxis: { gridcolor: "#292f37", zerolinecolor: "#3a424e", tickfont: { color: "#77818e", size: 10 }, linecolor: "#2a3039" },
  yaxis: { gridcolor: "#292f37", zerolinecolor: "#3a424e", tickfont: { color: "#77818e", size: 10 }, linecolor: "#2a3039" },
  showlegend: true,
  legend: { orientation: "h", y: 1.12, x: 0, font: { size: 10, color: "#b2bbc6" } },
  uirevision: "apex",
};

const config = {
  responsive: true,
  displayModeBar: false,
  scrollZoom: true,
  showTips: false,
};

export interface PlotViewProps {
  data: Data[];
  layout?: Partial<Layout>;
  className: string;
  summary: string;
  onClick?: (event: Readonly<PlotMouseEvent>) => void;
  revision?: number;
}

export default function PlotView({ data, layout, className, summary, onClick, revision }: PlotViewProps) {
  return (
    <figure className={className} aria-label={summary}>
      <figcaption className="srOnly">{summary}</figcaption>
      <Plot
        data={data}
        layout={{ ...plotTheme, ...layout }}
        config={config}
        useResizeHandler
        className="plotlyCanvas"
        onClick={onClick}
        revision={revision}
      />
    </figure>
  );
}
