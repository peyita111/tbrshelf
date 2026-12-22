import { Canvas, useFrame } from '@react-three/fiber'
import { useEffect, useRef, useState, type WheelEvent } from 'react'
import { MathUtils, TextureLoader } from 'three'
import type { Mesh, Texture } from 'three'
import type { Book } from './types'

const colors = ['#a7563d', '#68704d', '#7b3341', '#c28b56', '#6e4e69', '#4e6a68', '#d29a7d']

function BookObject({ book, offset, selected, onSelect }: {
  book: Book
  offset: number
  selected: boolean
  onSelect: () => void
}) {
  const group = useRef<Mesh>(null!)
  const [cover, setCover] = useState<Texture | null>(null)
  const [reduceMotion, setReduceMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const color = colors[Math.abs(book.id.split('').reduce((sum, char) => sum + char.charCodeAt(0), 0)) % colors.length]

  useEffect(() => {
    if (!book.cover_url) {
      setCover(null)
      return
    }
    const loader = new TextureLoader()
    loader.setCrossOrigin('anonymous')
    loader.load(book.cover_url, setCover, undefined, () => setCover(null))
  }, [book.cover_url])

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    const updatePreference = () => setReduceMotion(preference.matches)
    preference.addEventListener('change', updatePreference)
    return () => preference.removeEventListener('change', updatePreference)
  }, [])

  useFrame((_, delta) => {
    if (!group.current) return
    const targetX = offset * 0.39
    const targetZ = selected ? 0.7 : 0
    if (reduceMotion) {
      group.current.position.set(targetX, 0, targetZ)
      group.current.rotation.y = selected ? 0 : Math.PI / 2
      group.current.scale.setScalar(selected ? 1.08 : 0.88)
      return
    }
    group.current.position.x = MathUtils.damp(group.current.position.x, targetX, 8, delta)
    group.current.position.z = MathUtils.damp(group.current.position.z, targetZ, 8, delta)
    group.current.rotation.y = MathUtils.damp(group.current.rotation.y, selected ? 0 : Math.PI / 2, 9, delta)
    const scale = selected ? 1.08 : 0.88
    group.current.scale.setScalar(MathUtils.damp(group.current.scale.x, scale, 8, delta))
  })

  return (
    <mesh
      ref={group}
      position={[offset * 0.39, 0, 0]}
      onClick={(event) => { event.stopPropagation(); onSelect() }}
      onPointerOver={(event) => { event.stopPropagation(); document.body.style.cursor = 'pointer' }}
      onPointerOut={() => { document.body.style.cursor = 'default' }}
    >
      <boxGeometry args={[0.78, 1.9, 0.2]} />
      <meshStandardMaterial color={color} roughness={0.72} />
      {selected && cover && (
        <mesh position={[0, 0, 0.106]}>
          <planeGeometry args={[0.75, 1.87]} />
          <meshBasicMaterial map={cover} />
        </mesh>
      )}
    </mesh>
  )
}

export default function BookShelf3D({ books, selectedId, onSelect, onStep }: {
  books: Book[]
  selectedId: string | null
  onSelect: (book: Book) => void
  onStep: (direction: number) => void
}) {
  const lastWheelAt = useRef(0)
  const selectedIndex = Math.max(0, books.findIndex((book) => book.id === selectedId))
  const visible = books
    .map((book, index) => ({ book, index, offset: index - selectedIndex }))
    .filter((item) => Math.abs(item.offset) <= 5)

  if (books.length === 0) return null

  function handleWheel(event: WheelEvent<HTMLDivElement>) {
    if (Math.abs(event.deltaY) < 18) return
    const now = Date.now()
    if (now - lastWheelAt.current < 420) return
    lastWheelAt.current = now
    onStep(event.deltaY > 0 ? 1 : -1)
  }

  return (
    <div className="shelf-scene" aria-label="Interactive 3D bookshelf. Scroll here to move between books." onWheel={handleWheel}>
      <Canvas camera={{ position: [0, 0, 7], fov: 36 }} dpr={[1, 1.5]} fallback={<div className="scene-fallback">Use the book list below to browse your shelf.</div>}>
        <ambientLight intensity={1.5} />
        <directionalLight position={[-3, 5, 7]} intensity={2.2} />
        <mesh position={[0, -1.05, -0.2]}>
          <boxGeometry args={[9.4, 0.12, 0.65]} />
          <meshStandardMaterial color="#72513c" roughness={0.85} />
        </mesh>
        <mesh position={[0, 1.05, -0.2]}>
          <boxGeometry args={[9.4, 0.12, 0.65]} />
          <meshStandardMaterial color="#72513c" roughness={0.85} />
        </mesh>
        {visible.map(({ book, offset }) => (
          <BookObject
            key={book.id}
            book={book}
            offset={offset}
            selected={book.id === selectedId}
            onSelect={() => onSelect(book)}
          />
        ))}
      </Canvas>
    </div>
  )
}
