import { Component, type ReactNode } from 'react'

type Props = {
  feature:
    | 'Foyer'
    | 'Room controls'
    | 'Video player'
    | 'Music player'
    | 'File transfers'
    | 'Device library'
    | 'Room Cat'
    | 'Background'
    | 'Room view'
  children: ReactNode
}

type State = { failed: boolean; retried: boolean }

export default class ErrorBoundary extends Component<Props, State> {
  override state = { failed: false, retried: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidCatch(error: unknown) {
    // Error messages, URLs and stacks can contain filenames and invitations.
    console.warn('Foyer render failure', {
      feature: this.props.feature,
      category: error instanceof TypeError ? 'TypeError' : 'Error',
      retried: this.state.retried,
    })
  }

  override render() {
    if (!this.state.failed) return this.props.children
    const { feature } = this.props
    const reload = this.state.retried || feature === 'Foyer'
    return (
      <div role="alert" className="feature-error">
        <span>{feature} couldn’t load.</span>
        <button
          type="button"
          className="text-button"
          aria-label={'Retry ' + feature}
          onClick={() => this.setState({ failed: false, retried: true })}
        >
          Retry
        </button>
        {reload && (
          <>
            <span>Reloading interrupts playback and transfers.</span>
            <button
              type="button"
              className="text-button"
              onClick={() => window.location.reload()}
            >
              Reload tab
            </button>
          </>
        )}
      </div>
    )
  }
}
