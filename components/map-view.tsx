"use client";

import { useEffect, useRef, useState } from "react";
import { DeckGL } from "@deck.gl/react";
import { GeoJsonLayer } from "@deck.gl/layers";
import { WebMercatorViewport, type MapViewState, type PickingInfo } from "@deck.gl/core";
import { Map } from "react-map-gl/maplibre";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Feature, FeatureCollection, Geometry } from "geojson";
import type { Bbox, FeatureProperties } from "@/lib/types";

// Free, no-token vector basemap with automatic level-of-detail.
const BASEMAP = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";

const DEFAULT_VIEW: MapViewState = {
  longitude: 103.82,
  latitude: 1.35,
  zoom: 10,
  pitch: 0,
  bearing: 0,
};

type Rgba = [number, number, number, number];
const SLATE_FILL: Rgba = [100, 116, 139, 50];
const SLATE_LINE: Rgba = [100, 116, 139, 255];
const AMBER: Rgba = [251, 191, 36, 255];
const AMBER_FILL: Rgba = [251, 191, 36, 90];
const EMERALD: Rgba = [167, 243, 208, 255];
const EMERALD_FILL: Rgba = [16, 185, 129, 200];
const VIOLET: Rgba = [221, 214, 254, 255];
const VIOLET_FILL: Rgba = [167, 139, 250, 220];
// Bright yellow for a measured distance line so it reads as a highlight.
const DISTANCE_LINE: Rgba = [253, 224, 71, 255];

// Cycled by `bufferIndex` so stacked persistent buffers read as distinct shadows.
const BUFFER_PALETTE: { fill: Rgba; line: Rgba }[] = [
  { fill: [56, 189, 248, 25], line: [56, 189, 248, 200] }, // sky
  { fill: [251, 191, 36, 25], line: [251, 191, 36, 200] }, // amber
  { fill: [52, 211, 153, 25], line: [52, 211, 153, 200] }, // emerald
  { fill: [244, 114, 182, 25], line: [244, 114, 182, 200] }, // pink
  { fill: [129, 140, 248, 25], line: [129, 140, 248, 200] }, // indigo
];

type GeoF = Feature<Geometry, FeatureProperties>;

function bufferStyle(f: GeoF): { fill: Rgba; line: Rgba } {
  const idx = typeof f.properties?.bufferIndex === "number" ? f.properties.bufferIndex : 0;
  return BUFFER_PALETTE[idx % BUFFER_PALETTE.length];
}

interface MapViewProps {
  dataset: FeatureCollection<Geometry, FeatureProperties>;
  datasetBbox: Bbox | null;
  selectedIds: number[];
  onToggleSelect: (id: number) => void;
  /** Transient result features from the latest operation (highlights, OSM pins). */
  result: FeatureCollection<Geometry, FeatureProperties> | null;
  /** Persistent, accumulating buffer overlays. */
  buffers: FeatureCollection<Geometry, FeatureProperties>;
}

export function MapView({
  dataset,
  datasetBbox,
  selectedIds,
  onToggleSelect,
  result,
  buffers,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [viewState, setViewState] = useState<MapViewState>(DEFAULT_VIEW);

  // Fit the viewport to the dataset extent whenever it changes.
  useEffect(() => {
    const el = containerRef.current;
    if (!datasetBbox || !el) return;
    const { clientWidth: width, clientHeight: height } = el;
    if (!width || !height) return;
    const [minLng, minLat, maxLng, maxLat] = datasetBbox;
    try {
      const { longitude, latitude, zoom } = new WebMercatorViewport({
        width,
        height,
      }).fitBounds(
        [
          [minLng, minLat],
          [maxLng, maxLat],
        ],
        { padding: 60 },
      );
      setViewState((s) => ({ ...s, longitude, latitude, zoom: Math.min(zoom, 16) }));
    } catch {
      // ignore degenerate bbox
    }
  }, [datasetBbox]);

  const selected = new Set(selectedIds);
  const selectedFeatures = dataset.features.filter(
    (f) => typeof f.id === "number" && selected.has(f.id),
  );

  const isNearby = (f: GeoF) => f.properties?.kind === "nearby";
  const isDistance = (f: GeoF) => f.properties?.kind === "distance";

  const layers = [
    // Persistent buffer overlays sit beneath everything as translucent shadows.
    new GeoJsonLayer<FeatureProperties>({
      id: "buffers",
      data: buffers,
      pickable: false,
      stroked: true,
      filled: true,
      getFillColor: (f: GeoF) => bufferStyle(f).fill,
      getLineColor: (f: GeoF) => bufferStyle(f).line,
      getLineWidth: 2,
      lineWidthMinPixels: 1.5,
      updateTriggers: {
        getFillColor: buffers.features.length,
        getLineColor: buffers.features.length,
      },
    }),
    new GeoJsonLayer<FeatureProperties>({
      id: "dataset",
      data: dataset,
      pickable: true,
      stroked: true,
      filled: true,
      pointType: "circle",
      getFillColor: SLATE_FILL,
      getLineColor: SLATE_LINE,
      getPointRadius: 30,
      pointRadiusMinPixels: 5,
      pointRadiusMaxPixels: 12,
      getLineWidth: 2,
      lineWidthMinPixels: 1.5,
      // points get a solid fill so they read as markers
      updateTriggers: {},
    }),
    new GeoJsonLayer<FeatureProperties>({
      id: "result",
      data: result ?? { type: "FeatureCollection", features: [] },
      pickable: true,
      stroked: true,
      filled: true,
      pointType: "circle",
      getFillColor: (f: GeoF) => (isNearby(f) ? VIOLET_FILL : EMERALD_FILL),
      getLineColor: (f: GeoF) =>
        isDistance(f) ? DISTANCE_LINE : isNearby(f) ? VIOLET : EMERALD,
      getLineWidth: (f: GeoF) => (isDistance(f) ? 5 : 3),
      updateTriggers: {
        getFillColor: result,
        getLineColor: result,
        getLineWidth: result,
      },
      getPointRadius: 60,
      pointRadiusMinPixels: 10,
      pointRadiusMaxPixels: 22,
      lineWidthMinPixels: 3,
    }),
    new GeoJsonLayer<FeatureProperties>({
      id: "selection",
      data: { type: "FeatureCollection", features: selectedFeatures },
      pickable: false,
      stroked: true,
      filled: true,
      pointType: "circle",
      getFillColor: AMBER_FILL,
      getLineColor: AMBER,
      getPointRadius: 55,
      pointRadiusMinPixels: 9,
      pointRadiusMaxPixels: 18,
      getLineWidth: 3,
      lineWidthMinPixels: 2.5,
    }),
  ];

  const handleClick = (info: PickingInfo) => {
    const obj = info.object as GeoF | undefined;
    if (obj && typeof obj.id === "number") onToggleSelect(obj.id);
  };

  return (
    <div ref={containerRef} className="relative h-full w-full">
      <DeckGL
        viewState={viewState}
        controller
        layers={layers}
        onViewStateChange={(e) => setViewState(e.viewState as MapViewState)}
        onClick={handleClick}
        getCursor={({ isHovering }) => (isHovering ? "pointer" : "grab")}
        getTooltip={({ object }: PickingInfo) => {
          const props = (object as GeoF | undefined)?.properties;
          if (!props) return null;
          const lines: string[] = [];
          if (typeof props.name === "string") lines.push(props.name);
          if (typeof props.category === "string") lines.push(props.category);
          if (typeof props.distanceKm === "number")
            lines.push(`${props.distanceKm.toFixed(1)} km`);
          return lines.length ? { text: lines.join("\n") } : null;
        }}
      >
        <Map mapStyle={BASEMAP} />
      </DeckGL>
    </div>
  );
}
