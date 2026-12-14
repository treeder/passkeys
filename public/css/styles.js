import { css } from 'lit'

export const styles = css`
  .flex {
    display: flex;
  }
  .col {
    flex-direction: column;
  }
  .g24 {
    gap: 24px;
  }
  .aic {
    align-items: center;
  }
  .error {
    background: var(--md-sys-color-error-container, #ffdad6);
    color: var(--md-sys-color-on-error-container, #93000a);
    border: 1px solid var(--md-sys-color-error, #ba1a1a);
    border-radius: 8px;
    padding: 12px 14px;
    font-size: 0.9rem;
    line-height: 1.45;
    box-sizing: border-box;
    width: 100%;
  }
  .success,
  .status {
    background: var(--md-sys-color-success-container, var(--md-sys-color-secondary-container, #e6f4ea));
    color: var(--md-sys-color-on-success-container, var(--md-sys-color-on-secondary-container, #0d652d));
    border: 1px solid var(--md-sys-color-success, var(--md-sys-color-outline-variant, #c2c7ce));
    border-radius: 8px;
    padding: 12px 14px;
    font-size: 0.9rem;
    line-height: 1.45;
    box-sizing: border-box;
    width: 100%;
  }
`
