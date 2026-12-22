import React from 'react';

/**
 * Keeps the chart dock / entity chrome up when MapLibre or a map overlay throws.
 */
export default class MapErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('Map subtree crashed', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="chart-map-fallback" data-testid="map-fallback" role="status">
          <p>
            <b>Map unavailable.</b>
          </p>
          <p className="muted">
            Holders and tables still work — try another browser if you need the chart.
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}
