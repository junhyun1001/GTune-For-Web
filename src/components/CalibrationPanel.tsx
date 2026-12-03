import React from 'react';

export type CalibrationMode = 'release' | 'press';

export interface CalibrationFeedback {
  kind: 'success' | 'warning' | 'error';
  message: string;
}

interface CalibrationPanelProps {
  isConnected: boolean;
  isBusy: boolean;
  pendingMode: CalibrationMode | null;
  runningMode: CalibrationMode | null;
  isKeyInputLocked: boolean;
  feedback: CalibrationFeedback | null;
  onPrepareRelease: () => void;
  onPreparePress: () => void;
  onConfirmStart: () => void;
  onCancelPending: () => void;
  onEmergencyUnlock: () => void;
}

export const CalibrationPanel: React.FC<CalibrationPanelProps> = ({
  isConnected,
  isBusy,
  pendingMode,
  runningMode,
  isKeyInputLocked,
  feedback,
  onPrepareRelease,
  onPreparePress,
  onConfirmStart,
  onCancelPending,
  onEmergencyUnlock,
}) => {
  const isActionDisabled = !isConnected || isBusy || runningMode !== null;

  return (
    <section className="calibration-panel-embedded" aria-label="스위치 보정">
      <div className="calibration-toolbar">
        <span className="calib-badge">USB 유선 · WIN 모드 전용</span>
        <div className="calibration-header-actions">
          {isKeyInputLocked && (
            <span className="lock-pill" role="status">
              키 입력 일시 잠금 중
            </span>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-small"
            onClick={onEmergencyUnlock}
            disabled={!isConnected || runningMode !== null}
            title="보정 중단 후 키보드 입력이 멈춰 있을 때 입력 잠금을 즉시 해제합니다."
          >
            키 잠금 해제
          </button>
        </div>
      </div>

      <div className="calibration-guide-grid">
        <div className="calibration-guide-card">
          <span className="guide-badge release">증상 1</span>
          <h3>키를 누르지 않아도 입력될 때</h3>
          <p className="calibration-guide-desc">
            누르지 않은 키가 혼자 입력되거나, 다른 키가 같이 눌릴 때 사용합니다.
          </p>
          <ol className="calibration-guide-steps">
            <li>키보드에서 양손을 완전히 뗀 상태를 유지합니다.</li>
            <li>
              아래 <strong>릴리즈 캘리브레이션</strong>을 클릭해 보정을 진행합니다.
            </li>
            <li>완료 문구가 나오면 정상 입력 여부를 확인합니다.</li>
          </ol>
        </div>

        <div className="calibration-guide-card">
          <span className="guide-badge press">증상 2</span>
          <h3>눌러도 입력이 정상적이지 않을 때</h3>
          <p className="calibration-guide-desc">
            10번 중 1~5번 정도 안 눌리거나, 모서리를 누를 때 또는 세게 눌러야 입력될 때 사용합니다.
          </p>
          <ol className="calibration-guide-steps">
            <li>
              먼저 <strong>릴리즈 캘리브레이션</strong>을 1회 완료합니다.
            </li>
            <li>
              <strong>프레스 캘리브레이션</strong>을 누른 뒤, 이상 키를 끝까지 꾹 누른 상태로{' '}
              <strong>보정 시작</strong>을 클릭합니다.
            </li>
            <li>완료 문구가 나올 때까지 키를 떼지 말고 유지한 뒤 손을 떼세요.</li>
          </ol>
        </div>
      </div>

      {!isConnected && (
        <div className="banner banner-info">
          <span>
            스위치 보정을 실행하려면 키보드를 USB 유선 및 <strong>WIN 모드</strong>로 연결한 뒤 상단의{' '}
            <strong>키보드 연결</strong> 버튼을 눌러주세요.
          </span>
        </div>
      )}

      {feedback && (
        <div
          className={`banner ${
            feedback.kind === 'error'
              ? 'banner-error'
              : feedback.kind === 'warning'
                ? 'banner-warning'
                : 'banner-success'
          }`}
          role="status"
        >
          <span>{feedback.message}</span>
        </div>
      )}

      {runningMode !== null ? (
        <div className="calibration-running-box" role="status" aria-live="polite">
          <span className="calibration-spinner" aria-hidden="true" />
          <div className="calibration-running-text">
            <strong>
              {runningMode === 'release'
                ? '키를 입력하지 마세요! 릴리즈 캘리브레이션 보정이 진행 중입니다…'
                : '키를 떼지 마세요! 프레스 캘리브레이션 보정이 진행 중입니다…'}
            </strong>
            <p className="calibration-helper-text">
              보정이 완료될 때까지 USB 케이블을 분리하지 마세요. (최대 15초 소요, 종료 시 키 입력 잠금이 자동 해제됩니다)
            </p>
          </div>
        </div>
      ) : pendingMode !== null ? (
        <div
          className={`calibration-confirm-box ${pendingMode === 'press' ? 'is-press' : 'is-release'}`}
          role="alert"
        >
          <div className="calibration-confirm-body">
            <strong>
              {pendingMode === 'release'
                ? '릴리즈 캘리브레이션 실행 전 확인'
                : '프레스 캘리브레이션 실행 전 확인 (키 입력 일시 잠금됨)'}
            </strong>
            {pendingMode === 'release' ? (
              <p className="calibration-helper-text">
                키보드 위에 올려둔 물건이나 손을 모두 치우고 <strong>어떤 키도 눌리지 않은 상태</strong>에서{' '}
                <strong>보정 시작</strong>을 눌러주세요.
              </p>
            ) : (
              <p className="calibration-helper-text">
                현재 키 입력이 임시 잠겨 있으므로 안심하고 누를 수 있습니다.{' '}
                <strong>입력이 잘 안 되는 키를 끝까지 꾹 누른 상태를 유지</strong>한 채로 마우스로{' '}
                <strong>보정 시작</strong>을 클릭하고, 완료 문구가 나올 때까지 키를 떼지 마세요.
              </p>
            )}
          </div>
          <div className="calibration-confirm-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={onConfirmStart}
              disabled={!isConnected || isBusy}
            >
              보정 시작
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={onCancelPending}
              disabled={isBusy}
            >
              취소
            </button>
          </div>
        </div>
      ) : (
        <div className="calibration-actions-grid">
          <button
            type="button"
            className="calibration-action-btn release"
            onClick={onPrepareRelease}
            disabled={isActionDisabled}
          >
            <div className="calibration-action-head">
              <span className="calibration-action-title">1. 릴리즈 캘리브레이션</span>
              <span className="calibration-action-code">0xDB → 0xDA</span>
            </div>
            <span className="calibration-action-desc">
              모든 키에서 손을 뗀 기본 상태(미입력 기준점)를 재측정합니다.
            </span>
          </button>

          <button
            type="button"
            className="calibration-action-btn press"
            onClick={onPreparePress}
            disabled={isActionDisabled}
          >
            <div className="calibration-action-head">
              <span className="calibration-action-title">2. 프레스 캘리브레이션</span>
              <span className="calibration-action-code">0xDD → 0xDE</span>
            </div>
            <span className="calibration-action-desc">
              키 입력을 일시 잠근 뒤, 이상 키를 끝까지 꾹 누른 상태의 입력 임계값을 재설정합니다.
            </span>
          </button>
        </div>
      )}
    </section>
  );
};
