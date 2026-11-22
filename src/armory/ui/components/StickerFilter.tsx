import React, { useEffect, useState } from 'react';

export type FilterTab = 'stickers' | 'slab' | 'skins' | 'graffiti' | 'music';

/** One section of the panel: a category and the values it can filter on. */
export type FilterFacet = { id: string; title: string; options: { id: string; label: string }[] };

export interface FilterProps {
  activeTab: FilterTab;
  /** The categories to offer, built from the items the dialog is showing. */
  facets: FilterFacet[];
  onFilterChange?: (filters: Record<string, string[]>) => void;
}

export function StickerFilter({ activeTab, facets, onFilterChange }: FilterProps) {
  const [isOpen, setIsOpen] = useState(false);

  // Independent filter states per view so switching tabs preserves user selections
  const [selectedStickerFilters, setSelectedStickerFilters] = useState<Record<string, string[]>>({});

  // A Sticker Slab is a sticker inside a case, so it offers the sticker
  // categories; its selections are kept apart from the plain sticker ones.
  const [selectedSlabFilters, setSelectedSlabFilters] = useState<Record<string, string[]>>({});

  const [selectedSkinFilters, setSelectedSkinFilters] = useState<Record<string, string[]>>({});

  // Graffiti and music kits are stacked catalogues of their own, so their
  // filters are kept apart from the sticker ones (a graffiti has a tint a
  // sticker has no value for, and a shared state would filter everything out).
  const [selectedGraffitiFilters, setSelectedGraffitiFilters] = useState<Record<string, string[]>>({});
  const [selectedMusicFilters, setSelectedMusicFilters] = useState<Record<string, string[]>>({});

  // Accordion states per view
  const [expandedStickers, setExpandedStickers] = useState<Record<string, boolean>>({});
  const [expandedSkins, setExpandedSkins] = useState<Record<string, boolean>>({});

  const loading = false;
  const error: string | null = null;

  // The first section of a fresh tab starts open so the panel is never blank.
  useEffect(() => {
    const first = facets.length > 0 ? { [facets[0].id]: true } : {};
    setExpandedStickers(first);
    setExpandedSkins(first);
  }, [activeTab, facets]);

  const currentCategories = facets;
  const currentFilters =
    activeTab === 'skins'
      ? selectedSkinFilters
      : activeTab === 'slab'
        ? selectedSlabFilters
        : activeTab === 'graffiti'
          ? selectedGraffitiFilters
          : activeTab === 'music'
            ? selectedMusicFilters
            : selectedStickerFilters;

  // --- TOGGLE HANDLERS ---
  const setFiltersForTab = (next: Record<string, string[]>) => {
    if (activeTab === 'slab') setSelectedSlabFilters(next);
    else if (activeTab === 'stickers') setSelectedStickerFilters(next);
    else if (activeTab === 'graffiti') setSelectedGraffitiFilters(next);
    else if (activeTab === 'music') setSelectedMusicFilters(next);
    else setSelectedSkinFilters(next);
    onFilterChange?.(next);
  };

  const toggleOption = (categoryId: string, optionId: string) => {
    const current = currentFilters[categoryId] || [];
    const updated = current.includes(optionId)
      ? current.filter((id) => id !== optionId)
      : [...current, optionId];
    setFiltersForTab({ ...currentFilters, [categoryId]: updated });
  };

  const toggleSection = (id: string) => {
    if (activeTab === 'skins') setExpandedSkins((prev) => ({ ...prev, [id]: !prev[id] }));
    else setExpandedStickers((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const clearAll = () => setFiltersForTab({});

  // Notify parent when activeTab switches so parent receives that tab's active filters
  useEffect(() => {
    onFilterChange?.(
      activeTab === 'skins'
        ? selectedSkinFilters
        : activeTab === 'slab'
          ? selectedSlabFilters
          : activeTab === 'graffiti'
            ? selectedGraffitiFilters
            : activeTab === 'music'
              ? selectedMusicFilters
              : selectedStickerFilters,
    );
  }, [activeTab]);

  // --- ACTIVE PILLS ---
  const activePills: { categoryId: string; optionId: string; label: string }[] = [];

  currentCategories.forEach((cat) => {
    const selectedIds = currentFilters[cat.id] || [];
    selectedIds.forEach((id) => {
      const opt = cat.options.find((o) => o.id === id);
      if (opt) {
        activePills.push({
          categoryId: cat.id,
          optionId: opt.id,
          label: `${cat.title}: ${opt.label}`,
        });
      }
    });
  });

  const totalActiveCount = activePills.length;

  return (
    <>
      <style>{`
        @keyframes spin {
          to { transform: rotate(360deg); }
        }
        @keyframes auroraMove1 {
          0% { transform: translate(0%, 0%) scale(1) rotate(0deg); }
          35% { transform: translate(-15%, 20%) scale(1.15) rotate(15deg); }
          70% { transform: translate(10%, -10%) scale(0.9) rotate(-10deg); }
          100% { transform: translate(0%, 0%) scale(1) rotate(0deg); }
        }
        @keyframes auroraMove2 {
          0% { transform: translate(0%, 0%) scale(1) rotate(0deg); }
          35% { transform: translate(20%, -15%) scale(1.2) rotate(-15deg); }
          70% { transform: translate(-10%, 15%) scale(0.85) rotate(12deg); }
          100% { transform: translate(0%, 0%) scale(1) rotate(0deg); }
        }
        .aurora-orb-1 { animation: auroraMove1 10s ease-in-out infinite; }
        .aurora-orb-2 { animation: auroraMove2 14s ease-in-out infinite; }
        .filter-trigger-btn {
          transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.25s ease;
        }
        .filter-trigger-btn:hover {
          transform: scale(1.06);
          box-shadow: 0 8px 24px rgba(168, 85, 247, 0.35);
        }
        .filter-trigger-btn:active {
          transform: scale(0.94);
        }
        .filter-popover {
          transform-origin: top left;
          transition:
            opacity 0.34s cubic-bezier(0.22, 1, 0.36, 1),
            transform 0.38s cubic-bezier(0.22, 1, 0.36, 1),
            visibility 0.38s;
        }
        .filter-popover.closed {
          opacity: 0;
          transform: scale(0.15) translate(-12px, -12px);
          pointer-events: none;
          visibility: hidden;
        }
        .filter-popover.open {
          opacity: 1;
          transform: scale(1) translate(0, 0);
          pointer-events: auto;
          visibility: visible;
        }
        .accordion-grid {
          display: grid;
          grid-template-rows: 0fr;
          transition: grid-template-rows 0.32s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.25s ease;
          opacity: 0;
        }
        .accordion-grid.expanded {
          grid-template-rows: 1fr;
          opacity: 1;
        }
        .accordion-inner {
          overflow: hidden;
        }
        .option-row {
          transition: background-color 0.15s ease, transform 0.12s ease;
          border-radius: 6px;
          padding: 5px 6px;
          margin: 0 -6px;
          white-space: nowrap;
        }
        .option-row:hover {
          background-color: rgba(255, 255, 255, 0.08);
        }
        .option-row:active {
          transform: scale(0.98);
        }
        .custom-scroll::-webkit-scrollbar {
          width: 5px;
        }
        .custom-scroll::-webkit-scrollbar-track {
          background: transparent;
        }
        .custom-scroll::-webkit-scrollbar-thumb {
          background: rgba(216, 180, 254, 0.35);
          border-radius: 999px;
        }
        .custom-scroll::-webkit-scrollbar-thumb:hover {
          background: rgba(216, 180, 254, 0.55);
        }
      `}</style>

      <div style={styles.anchorContainer}>
        {/* Trigger Button */}
        <button
          onClick={() => setIsOpen((prev) => !prev)}
          className="filter-trigger-btn"
          style={styles.circleButton}
          aria-label="Toggle Filters"
          title="Filters"
        >
          <svg
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{
              transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)',
              transition: 'transform 0.32s cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
          </svg>

          {totalActiveCount > 0 && !isOpen && (
            <span style={styles.badgeCount}>{totalActiveCount}</span>
          )}
        </button>

        {/* Dialog Frame */}
        <div className={`filter-popover ${isOpen ? 'open' : 'closed'}`} style={styles.card}>
          {/* Moving Aurora Background */}
          <div style={styles.movingBackground}>
            <div className="aurora-orb-1" style={styles.auroraOrb1} />
            <div className="aurora-orb-2" style={styles.auroraOrb2} />
            <div style={styles.noiseOverlay} />
          </div>

          <div style={styles.foregroundContent}>
            {/* Header */}
            <div style={styles.header}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={styles.headerTitle}>Filters</span>
                {totalActiveCount > 0 && (
                  <span style={styles.headerPillCount}>{totalActiveCount}</span>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <button
                  onClick={clearAll}
                  style={{
                    ...styles.clearAllBtn,
                    opacity: totalActiveCount > 0 ? 1 : 0.4,
                    cursor: totalActiveCount > 0 ? 'pointer' : 'default',
                  }}
                  disabled={totalActiveCount === 0}
                >
                  Clear all
                </button>
                <button
                  onClick={() => setIsOpen(false)}
                  style={styles.closeBtn}
                  aria-label="Close Filters"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="custom-scroll" style={styles.cardBody}>
              {loading ? (
                <div style={styles.stateBox}>
                  <div style={styles.spinner} />
                  <span style={{ fontSize: '13px', color: 'rgba(255,255,255,0.75)' }}>
                    Fetching ByMykel API attributes...
                  </span>
                </div>
              ) : error ? (
                <div style={styles.stateBox}>
                  <span style={{ fontSize: '13px', color: '#FCA5A5' }}>{error}</span>
                </div>
              ) : (
                <>
                  {activePills.length > 0 && (
                    <div style={styles.pillsContainer}>
                      {activePills.map((pill) => (
                        <div key={`${pill.categoryId}-${pill.optionId}`} style={styles.pill}>
                          <span>{pill.label}</span>
                          <button
                            onClick={() => toggleOption(pill.categoryId, pill.optionId)}
                            style={styles.pillRemoveBtn}
                            aria-label={`Remove ${pill.label}`}
                          >
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                              <line x1="18" y1="6" x2="6" y2="18" />
                              <line x1="6" y1="6" x2="18" y2="18" />
                            </svg>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div style={styles.sectionsList}>
                    {currentCategories.map((category) => {
                      const isExpanded =
                        activeTab === 'skins'
                          ? expandedSkins[category.id]
                          : expandedStickers[category.id];
                      const selectedCount = (currentFilters[category.id] || []).length;

                      return (
                        <div key={`${activeTab}-${category.id}`} style={styles.section}>
                          <button
                            onClick={() => toggleSection(category.id)}
                            style={styles.sectionHeader}
                          >
                            <div style={styles.sectionTitleGroup}>
                              <svg
                                width="14"
                                height="14"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="#FFFFFF"
                                strokeWidth="2.2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                style={{
                                  opacity: 0.75,
                                  transform: isExpanded ? 'rotate(0deg)' : 'rotate(-90deg)',
                                  transition: 'transform 0.28s cubic-bezier(0.22, 1, 0.36, 1)',
                                }}
                              >
                                <polyline points="6 9 12 15 18 9" />
                              </svg>
                              <span style={styles.sectionTitle}>{category.title}</span>
                              <span style={styles.totalCount}>({category.options.length})</span>
                            </div>

                            {selectedCount > 0 && (
                              <span style={styles.activeFilterCount}>
                                {selectedCount} {selectedCount === 1 ? 'filter' : 'filters'}
                              </span>
                            )}
                          </button>

                          <div className={`accordion-grid ${isExpanded ? 'expanded' : ''}`}>
                            <div className="accordion-inner">
                              <div className="custom-scroll" style={styles.optionsList}>
                                {category.options.map((option) => {
                                  const isChecked = (currentFilters[category.id] || []).includes(option.id);
                                  return (
                                    <label
                                      key={option.id}
                                      onClick={() => toggleOption(category.id, option.id)}
                                      className="option-row"
                                      style={styles.optionRow}
                                    >
                                      <div
                                        style={{
                                          ...styles.checkbox,
                                          ...(isChecked
                                            ? styles.checkboxChecked
                                            : styles.checkboxUnchecked),
                                        }}
                                      >
                                        {isChecked && (
                                          <svg
                                            width="11"
                                            height="11"
                                            viewBox="0 0 24 24"
                                            fill="none"
                                            stroke="#0B0914"
                                            strokeWidth="3.2"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                          >
                                            <polyline points="20 6 9 17 4 12" />
                                          </svg>
                                        )}
                                      </div>
                                      <span style={styles.optionLabel}>{option.label}</span>
                                    </label>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

const styles: Record<string, React.CSSProperties> = {
  anchorContainer: {
    position: 'relative',
    display: 'inline-block',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif',
    color: '#FFFFFF',
  },
  circleButton: {
    width: '46px',
    height: '46px',
    borderRadius: '50%',
    backgroundColor: '#09090B',
    border: '1px solid rgba(167, 139, 250, 0.35)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    position: 'relative',
    boxShadow: '0 6px 20px rgba(0, 0, 0, 0.65)',
  },
  badgeCount: {
    position: 'absolute',
    top: '-3px',
    right: '-3px',
    backgroundColor: '#9333EA',
    color: '#FFFFFF',
    fontSize: '11px',
    fontWeight: 600,
    minWidth: '18px',
    height: '18px',
    borderRadius: '999px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '0 5px',
    border: '2px solid #050507',
  },
  card: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: 'max-content',
    minWidth: '270px',
    maxWidth: '320px',
    maxHeight: '84vh',
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: '#07060A',
    border: '1px solid rgba(167, 139, 250, 0.28)',
    borderRadius: '20px',
    boxSizing: 'border-box',
    overflow: 'hidden',
    boxShadow: '0 24px 50px rgba(0, 0, 0, 0.8), 0 0 35px rgba(124, 58, 237, 0.2)',
    zIndex: 50,
  },
  movingBackground: {
    position: 'absolute',
    inset: 0,
    overflow: 'hidden',
    zIndex: 0,
    backgroundColor: '#07060A',
  },
  auroraOrb1: {
    position: 'absolute',
    top: '-20%',
    right: '-20%',
    width: '260px',
    height: '260px',
    borderRadius: '50%',
    background: 'radial-gradient(circle, rgba(147, 51, 234, 0.75) 0%, rgba(107, 33, 168, 0.3) 50%, transparent 80%)',
    filter: 'blur(35px)',
    opacity: 0.85,
  },
  auroraOrb2: {
    position: 'absolute',
    bottom: '-20%',
    left: '-20%',
    width: '280px',
    height: '280px',
    borderRadius: '50%',
    background: 'radial-gradient(circle, rgba(168, 85, 247, 0.65) 0%, rgba(76, 29, 149, 0.25) 60%, transparent 85%)',
    filter: 'blur(40px)',
    opacity: 0.8,
  },
  noiseOverlay: {
    position: 'absolute',
    inset: 0,
    backgroundImage: `url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='noiseFilter'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.8' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23noiseFilter)' opacity='0.055'/%3E%3C/svg%3E")`,
    pointerEvents: 'none',
  },
  foregroundContent: {
    position: 'relative',
    zIndex: 1,
    display: 'flex',
    flexDirection: 'column',
    padding: '18px 16px 18px 20px',
    maxHeight: '84vh',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '14px',
    paddingRight: '4px',
  },
  cardBody: {
    overflowY: 'auto',
    maxHeight: 'calc(84vh - 60px)',
    paddingRight: '6px',
  },
  headerTitle: {
    fontSize: '16px',
    fontWeight: 600,
    color: '#FFFFFF',
    letterSpacing: '-0.01em',
  },
  headerPillCount: {
    backgroundColor: 'rgba(167, 139, 250, 0.25)',
    color: '#FFFFFF',
    fontSize: '11px',
    fontWeight: 600,
    padding: '2px 7px',
    borderRadius: '999px',
  },
  clearAllBtn: {
    background: 'none',
    border: 'none',
    padding: 0,
    fontSize: '13px',
    color: 'rgba(255, 255, 255, 0.75)',
    fontFamily: 'inherit',
  },
  closeBtn: {
    background: 'rgba(255, 255, 255, 0.1)',
    border: 'none',
    borderRadius: '50%',
    width: '22px',
    height: '22px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
  },
  stateBox: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '10px',
    padding: '28px 0',
  },
  spinner: {
    width: '18px',
    height: '18px',
    border: '2px solid rgba(255, 255, 255, 0.2)',
    borderTop: '2px solid #FFFFFF',
    borderRadius: '50%',
    animation: 'spin 0.75s linear infinite',
  },
  pillsContainer: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '7px',
    marginBottom: '14px',
  },
  pill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    border: '1px solid rgba(255, 255, 255, 0.18)',
    borderRadius: '999px',
    padding: '4px 10px',
    fontSize: '12px',
    color: '#FFFFFF',
    whiteSpace: 'nowrap',
  },
  pillRemoveBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'none',
    border: 'none',
    padding: '1px',
    cursor: 'pointer',
    opacity: 0.8,
  },
  sectionsList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
    paddingBottom: '10px',
  },
  sectionHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    background: 'none',
    border: 'none',
    padding: '4px 0',
    cursor: 'pointer',
    width: '100%',
    fontFamily: 'inherit',
  },
  sectionTitleGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
  },
  sectionTitle: {
    fontSize: '14px',
    fontWeight: 500,
    color: '#FFFFFF',
  },
  totalCount: {
    fontSize: '12px',
    color: 'rgba(255, 255, 255, 0.55)',
  },
  activeFilterCount: {
    fontSize: '12px',
    color: '#D8B4FE',
    fontWeight: 500,
  },
  optionsList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    marginTop: '10px',
    maxHeight: '175px',
    overflowY: 'auto',
    paddingRight: '6px',
  },
  optionRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    cursor: 'pointer',
    userSelect: 'none',
  },
  checkbox: {
    width: '16px',
    height: '16px',
    borderRadius: '5px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    transition: 'all 0.16s cubic-bezier(0.22, 1, 0.36, 1)',
    flexShrink: 0,
  },
  checkboxUnchecked: {
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    border: '1px solid rgba(255, 255, 255, 0.28)',
  },
  checkboxChecked: {
    backgroundColor: '#FFFFFF',
    border: '1px solid #FFFFFF',
    transform: 'scale(1.05)',
  },
  optionLabel: {
    fontSize: '12px',
    color: '#FFFFFF',
  },
};

export default StickerFilter;
