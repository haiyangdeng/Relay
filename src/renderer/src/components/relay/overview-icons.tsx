import { useId } from 'react'

export function LayersIcon(): React.JSX.Element {
  const id = useId()
  return (
    <svg viewBox="0 0 48 48" fill={`url(#${id})`}>
      <linearGradient id={id} x2="0.3" y2="1">
        <stop stopColor="#9dffde" />
        <stop offset="1" stopColor="#13d5a6" />
      </linearGradient>
      {[14, 7, 0].map((offset) => (
        <g key={offset} transform={`translate(0 ${offset})`}>
          <path d="M3 14h42v3q0 1.8-2.2 3L27 28q-3 1.6-6 0L5.2 20Q3 18.8 3 17Z" fill="#00be99" />
          <path
            d="M5 12 21 4q3-1.6 6 0l16 8q4 2.2 0 4.5l-16 8q-3 1.6-6 0l-16-8Q1 14.2 5 12Z"
            stroke="#baffef"
            strokeWidth=".75"
          />
        </g>
      ))}
    </svg>
  )
}

export function ShieldIcon(): React.JSX.Element {
  const id = useId()
  return (
    <svg viewBox="0 0 48 48">
      <linearGradient id={id} x1=".1" x2=".8" y2="1">
        <stop stopColor="#c69aff" />
        <stop offset=".5" stopColor="#975fff" />
        <stop offset="1" stopColor="#5b34ed" />
      </linearGradient>
      <path
        fill={`url(#${id})`}
        stroke="#cfb4ff"
        strokeWidth="1.2"
        d="M22 3q2-1.5 4 0 6 4.6 16 5.6 2 .2 2 2.6C44 29 38 39 25 45q-1 .6-2 0C10 39 4 29 4 11q0-2.2 2-2.4Q16 7.6 22 3Z"
      />
      <path fill="#fff" opacity=".11" d="M24 5Q16 10 7 11q0 22 17 32Z" />
      <path
        fill="none"
        stroke="#fff"
        strokeWidth="3.3"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="m15.5 23 5.5 5.5L32.5 17"
      />
    </svg>
  )
}

export function LaptopIcon(): React.JSX.Element {
  const id = useId()
  return (
    <svg viewBox="0 0 48 48">
      <linearGradient id={id} x2=".65" y2="1">
        <stop stopColor="#74f4ff" />
        <stop offset=".52" stopColor="#399aff" />
        <stop offset="1" stopColor="#375bfc" />
      </linearGradient>
      <rect x="5" y="5" width="38" height="33" rx="4.5" fill={`url(#${id})`} />
      <rect
        className="relay-laptop-screen"
        x="8.5"
        y="8.5"
        width="31"
        height="26"
        rx="2"
        stroke="#4fc4ff"
        fill="#b9f1ff"
      />
      <path d="M9 34 39 9v25Z" fill="#0493ff" opacity=".13" />
      <rect x="1" y="36" width="46" height="7" rx="3.5" fill={`url(#${id})`} />
      <path d="M19 37h10" stroke="#c0f6ff" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

export function ProxyIcon(): React.JSX.Element {
  const id = useId()
  return (
    <svg viewBox="0 0 48 48" fill="none" stroke={`url(#${id})`} strokeWidth="5">
      <linearGradient id={id} x2=".4" y2="1">
        <stop stopColor="#46e3ff" />
        <stop offset="1" stopColor="#136aff" />
      </linearGradient>
      <path d="M9 15Q9 25 24 25T39 15M24 25v8" />
      <circle cx="9" cy="10" r="5.5" />
      <circle cx="39" cy="10" r="5.5" />
      <circle cx="24" cy="38" r="5.5" />
    </svg>
  )
}

export function BackupIcon(): React.JSX.Element {
  const id = useId()
  return (
    <svg viewBox="0 0 48 48">
      <linearGradient id={id}>
        <stop stopColor="#ffc241" />
        <stop offset=".27" stopColor="#ffe174" />
        <stop offset=".75" stopColor="#ffa12f" />
        <stop offset="1" stopColor="#ff7614" />
      </linearGradient>
      {[31, 21, 11].map((y) => (
        <g key={y} transform={`translate(0 ${y})`}>
          <path fill={`url(#${id})`} d="M5 0h38v6a19 8 0 0 1-38 0Z" />
          <ellipse cx="24" rx="19" ry="8" fill="#ffce53" stroke="#fff1a9" strokeWidth="1.4" />
        </g>
      ))}
      <ellipse cx="23" cy="10" rx="18" ry="7" fill="#fff19b" opacity=".52" />
    </svg>
  )
}
