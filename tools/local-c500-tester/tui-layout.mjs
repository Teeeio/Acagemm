const finiteDimension = (value, fallback) => {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : fallback;
};

export const deriveDashboardLayout = ({ columns, rows } = {}) => {
  const viewportColumns = finiteDimension(columns, 120);
  const viewportRows = finiteDimension(rows, 40);
  const density = viewportRows >= 48 ? 'full' : viewportRows >= 34 ? 'compact' : 'tight';
  return {
    columns: viewportColumns,
    rows: viewportRows,
    height: Math.max(1, viewportRows - 2),
    density,
    candidateLimit: density === 'full' ? 5 : density === 'compact' ? 4 : viewportRows >= 27 ? 3 : 1,
    showMissionDetail: density === 'full',
    showEvidencePanels: density === 'full',
    showCompactSummary: density === 'compact',
    showEvents: density === 'full',
    compactViewport: viewportRows < 18,
    stepLineLimit: viewportRows < 18 ? 4 : 6,
    workflowLineLimit: viewportRows < 18 ? 0 : viewportRows < 30 ? 1 : 2,
    optionalCandidateLimit: viewportRows < 22 ? 0 : viewportRows < 30 ? 2 : 4,
    activityLimit: viewportRows < 27 ? 0 : 3,
    eventLimit: viewportRows < 34 ? 0 : 3,
  };
};
