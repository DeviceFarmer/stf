import {useState, type ReactNode} from 'react'

export type Scheme = 'light' | 'dark'

/** One reference component as figui3 draws it, in a frame, because its CSS restyles the whole page. */
export function Figui3({html, scheme, height}: {html: string, scheme: Scheme, height: number}) {
  const query = new URLSearchParams({scheme, html})
  return <iframe title='figui3' src={`/references/figui3.html?${query}`} style={{border: 0, width: '100%', height}} />
}

/** A screenshot. They belong to others, so git ignores them and this may find none. */
export function Shot({src, alt}: {src: string, alt: string}) {
  const [missing, setMissing] = useState(false)
  if (missing) {
    return <p style={{margin: 0, padding: 12, fontSize: 12}}>{alt}: no screenshot in .storybook/references/{src}</p>
  }
  return <img onError={() => setMissing(true)} src={`/references/${src}`} alt={alt} style={{display: 'block', maxWidth: '100%'}} />
}

/** The review page: the same component from every source, next to ours. */
export function References({sources}: {sources: Array<{title: string, from: string, content: ReactNode}>}) {
  return (
    <div style={{display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 16, padding: 16}}>
      {sources.map(({title, from, content}) => (
        <section key={title} aria-label={title}
          style={{border: '1px solid var(--mantine-color-default-border)', borderRadius: 8, overflow: 'hidden'}}>
          <header style={{padding: '8px 12px', borderBottom: '1px solid var(--mantine-color-default-border)'}}>
            <h2 style={{margin: 0, fontSize: 14}}>{title}</h2>
            <p style={{margin: 0, fontSize: 12, opacity: 0.7}}>{from}</p>
          </header>
          {content}
        </section>
      ))}
    </div>
  )
}
