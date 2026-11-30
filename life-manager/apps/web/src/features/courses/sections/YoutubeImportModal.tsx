import React from 'react';
import { FuiButton, FuiInput, FuiModal, FUI_TOKENS } from '@hermes/ui';
import { type Course } from '../api';
import type { CoursesData } from '../hooks/useCoursesData';

export interface YoutubeImportModalProps {
  data: CoursesData;
}

/** Modal: read-only YouTube crawler playlist importer (discovered playlists + manual ID). */
export function YoutubeImportModal({ data }: YoutubeImportModalProps) {
  const {
    youtubeModalOpen,
    setYoutubeModalOpen,
    manualPlaylistIdInput,
    setManualPlaylistIdInput,
    manualPlaylistTitleInput,
    setManualPlaylistTitleInput,
    youtubeData,
    handleImportYoutubePlaylist,
  } = data;

  return (
    <FuiModal
      open={youtubeModalOpen}
      onClose={() => setYoutubeModalOpen(false)}
      title="READ-ONLY YOUTUBE CRAWLER PLAYLIST IMPORTER (SQLITE_OPEN_READ_ONLY)"
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          fontFamily: FUI_TOKENS.fontMono,
          fontSize: '12px',
          borderRadius: '0px',
        }}
      >
        {!youtubeData?.db_available ? (
          <div
            data-testid="youtube-db-unavailable-banner"
            style={{
              padding: '10px',
              backgroundColor: '#261409',
              border: `1px solid ${FUI_TOKENS.accentAmber}`,
              color: FUI_TOKENS.accentAmber,
              borderRadius: '0px',
            }}
          >
            YOUTUBE SQLITE DB UNAVAILABLE // data/database/youtube-lists.sqlite is not present on disk (Read-Only Mode). Zero files were created.
          </div>
        ) : youtubeData.playlists.length === 0 ? (
          <div style={{ color: FUI_TOKENS.inkMuted }}>
            Connected to youtube-lists.sqlite (read-only), but 0 playlists were found.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ color: FUI_TOKENS.accentCyan, fontWeight: 700 }}>
              DISCOVERED YOUTUBE PLAYLISTS ({youtubeData.playlists.length})
            </div>
            {youtubeData.playlists.map((pl) => (
              <div
                key={pl.playlist_id}
                data-testid={`youtube-playlist-row-${pl.playlist_id}`}
                style={{
                  padding: '10px',
                  backgroundColor: FUI_TOKENS.bgCarbon,
                  border: `1px solid ${FUI_TOKENS.borderHairline}`,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '10px',
                  flexWrap: 'wrap',
                  borderRadius: '0px',
                }}
              >
                <div>
                  <div style={{ color: FUI_TOKENS.inkStark, fontWeight: 700 }}>{pl.title}</div>
                  <div style={{ color: FUI_TOKENS.inkMuted }}>
                    ID: {pl.playlist_id} · VIDEOS: {pl.video_count} · AI DISTILLED: {pl.distilled_count}
                  </div>
                </div>
                <FuiButton
                  type="button"
                  size="sm"
                  variant="primary"
                  data-testid={`import-playlist-btn-${pl.playlist_id}`}
                  onClick={() => handleImportYoutubePlaylist(pl.playlist_id, pl.title)}
                >
                  CONFIRM IMPORT {pl.title.toUpperCase()}
                </FuiButton>
              </div>
            ))}
          </div>
        )}

        {/* Manual Playlist ID Import Form */}
        <div
          style={{
            padding: '10px',
            backgroundColor: FUI_TOKENS.bgCarbon,
            border: `1px solid ${FUI_TOKENS.borderHairline}`,
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            borderRadius: '0px',
          }}
        >
          <div style={{ color: FUI_TOKENS.accentOrange, fontWeight: 700 }}>
            MANUAL PLAYLIST ID IMPORT
          </div>
          <FuiInput
            label="YOUTUBE PLAYLIST ID"
            placeholder="PL_..."
            value={manualPlaylistIdInput}
            onChange={(e) => setManualPlaylistIdInput(e.target.value)}
          />
          <FuiInput
            label="TITLE OVERRIDE (OPTIONAL)"
            placeholder="Custom Playlist Course Title"
            value={manualPlaylistTitleInput}
            onChange={(e) => setManualPlaylistTitleInput(e.target.value)}
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <FuiButton
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setYoutubeModalOpen(false)}
            >
              CLOSE
            </FuiButton>
            <FuiButton
              type="button"
              variant="primary"
              size="sm"
              data-testid="confirm-manual-youtube-import-btn"
              disabled={!manualPlaylistIdInput.trim()}
              onClick={() =>
                handleImportYoutubePlaylist(manualPlaylistIdInput, manualPlaylistTitleInput)
              }
            >
              CONFIRM IMPORT
            </FuiButton>
          </div>
        </div>
      </div>
    </FuiModal>
  );
}
