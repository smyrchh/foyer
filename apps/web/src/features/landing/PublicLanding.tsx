import type { ReactNode } from 'react'
import {
  ArrowUpRight,
  FolderCheck,
  Link2,
  Plus,
  UserRoundPlus,
} from 'lucide-react'
import PillNav from './PillNav'
import Wordmark from '../../components/ui/Wordmark'
import { SyncPreview, ListeningPreview } from './Showcases'

const repo = 'https://github.com/smyrchh/afterhours'
const links = [
  { label: 'Features', href: '#features' },
  { label: 'How it works', href: '#how' },
  { label: 'FAQ', href: '#faq' },
  { label: 'GitHub', href: repo, icon: <ArrowUpRight size={15} /> },
]

const questions = [
  [
    'What is Afterhours?',
    'A private room for watching or listening together. Choose who can play, pause or skip ahead for everyone.',
  ],
  [
    'Is it free?',
    'Yes. Creating and joining rooms is free. You bring your own movies and music.',
  ],
  [
    'Do I need an account?',
    'No. Pick a name to start an anonymous session. Clearing browser data or switching devices can cost you access to saved rooms.',
  ],
  [
    'Do we need the same file?',
    'Yes. Two versions of the same movie can have different cuts or timing. Choose a matching file or request a copy. On desktop Chromium, compatible MP4 files can start after prebuffering while the rest downloads.',
  ],
  [
    'Are my videos uploaded anywhere?',
    'Afterhours never uploads videos to an application server. If you choose to share one, WebRTC sends the file to the participant who accepts it. A relay may carry the encrypted data.',
  ],
  [
    'Which video and audio formats work?',
    'Try MP4, WebM or MKV for video, and MP3, WAV, M4A, AAC, Ogg or FLAC for music. The codecs inside a file matter. Your browser can prepare some formats locally, but support varies by device.',
  ],
  [
    'Can I use subtitles?',
    'Yes. Choose matching SRT or WebVTT files, or select the same supported text track in an MKV. For image-based or styled subtitles, use an external SRT or VTT file instead.',
  ],
  [
    'How many people can join a room?',
    'Three people in total, including the host. Anyone with the invite can try to join, so share it privately.',
  ],
  [
    'What happens if someone disconnects?',
    'Afterhours tries to reconnect. Persistent rooms save the queue and pause when everyone leaves. After a refresh, reselect your files or use a verified copy from Device library.',
  ],
  [
    'Can we watch Netflix or YouTube?',
    'No. Afterhours plays local files. It can’t open streaming links or share a subscription.',
  ],
]

function EntryLink() {
  return (
    <a href="#username" className="entry-link">
      Enter room <ArrowUpRight size={17} />
    </a>
  )
}

function Guide() {
  return (
    <section id="how" className="guide">
      <div className="public-width">
        <h2 className="sr-only">How it works</h2>
        <ol>
          <li>
            <UserRoundPlus />
            <h3>Create a room</h3>
            <p>Pick a display name. No sign-up needed.</p>
          </li>
          <li>
            <Link2 />
            <h3>Send the link</h3>
            <p>Copy the invite link for up to two friends.</p>
          </li>
          <li>
            <FolderCheck />
            <h3>Pick the same file</h3>
            <p>Everyone opens a matching copy. The host presses play.</p>
          </li>
        </ol>
      </div>
    </section>
  )
}

function Questions() {
  return (
    <section className="public-width questions" id="faq">
      <div id="about">
        <h2>You choose what to share.</h2>
        <p>
          Your browser plays the video, music and subtitles locally. Afterhours
          uses an internet connection to share playback timing, display names
          and file details, including a fingerprint to check for a match.
          Sending a file requires a separate offer and acceptance.
        </p>
        <a
          className="section-link"
          href={repo + '/blob/main/docs/MEDIA_ENGINE.md'}
        >
          How local playback works <ArrowUpRight size={16} />
        </a>
      </div>
      <div>
        <h2>FAQ</h2>
        {questions.map(([q, a]) => (
          <details key={q}>
            <summary>
              {q}
              <Plus size={19} aria-hidden="true" />
            </summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
    </section>
  )
}

export default function PublicLanding({
  children,
  utilities,
}: {
  children: ReactNode
  utilities: ReactNode
}) {
  return (
    <div className="public-page" id="home">
      <header className="public-width public-header">
        <PillNav
          logo={<Wordmark />}
          logoAlt="Afterhours home"
          items={links}
          action={<EntryLink />}
        />
      </header>
      <main>
        <section
          className="public-width public-hero"
          aria-label="Create or join a room"
        >
          <div className="entry-copy">
            <h1>
              <span className="sr-only">Afterhours. </span>Watch or listen{' '}
              <em>together.</em>
            </h1>
            <p>
              Invite up to two friends. Open the same film or song, or send a
              copy directly in the room. Playback stays in sync.
            </p>
            {children}
          </div>
          <SyncPreview />
        </section>
        <Guide />
        <ListeningPreview />
        <Questions />
      </main>
      <footer className="public-width public-footer">
        <a href="#home" aria-label="Back to top">
          <Wordmark />
        </a>
        <nav aria-label="Project">
          <a href="#about">About &amp; privacy</a>
          <a href={repo + '/blob/main/ARCHITECTURE.md'}>Documentation</a>
          <a href={repo + '/issues'}>Report an issue</a>
          <a href={repo}>GitHub</a>
        </nav>
        {utilities}
        <EntryLink />
      </footer>
    </div>
  )
}
