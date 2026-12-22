import { useEffect, useRef } from 'react'
import sky from '../../../../assets/images/dreamy/7_sky.png'
import farMountain from '../../../../assets/images/dreamy/1_mountain_in_the_distance.png'
import clouds from '../../../../assets/images/dreamy/2_clouds_fogs.png'
import mossRock from '../../../../assets/images/dreamy/3_moss_rock.png'
import closeMountain from '../../../../assets/images/dreamy/4_close_mountain_with_grass.png'
import character from '../../../../assets/images/dreamy/5_character_model.png'
import skyNight from '../../../../assets/images/dreamy-night/7_sky.png'
import farMountainNight from '../../../../assets/images/dreamy-night/1_mountain_in_the_distance.png'
import cloudsNight from '../../../../assets/images/dreamy-night/2_clouds_fogs.png'
import mossRockNight from '../../../../assets/images/dreamy-night/3_moss_rock.png'
import closeMountainNight from '../../../../assets/images/dreamy-night/4_close_mountain_with_grass.png'
import characterNight from '../../../../assets/images/dreamy-night/5_character_model.png'
import { initCharmScene } from '../charm-scene'

// The prototype's home scenery: static art layers (sky, mountains, moss, woman)
// and the motion that lives on top of them (cloud drift, bloom, orbs, rays,
// haze and fairy dust). The M4A4 and the swinging charm are the real 3D layer
// from the prototype, drawn in the WebGL canvas between the moss and the woman.
// The dust motes are random; they are made once when the module loads and then
// animate on their own.
//
// Every scenery layer has a day copy and a night copy. The night styles in
// shared/night.css crossfade between them when <html data-theme="night">.
const MOTES = Array.from({ length: 34 }, () => {
  const size = 1.4 + Math.random() * 3.4
  const big = Math.random() > 0.82
  return {
    left: `${4 + Math.random() * 92}%`,
    top: `${4 + Math.random() * 82}%`,
    size: `${(big ? size * 2.2 : size).toFixed(1)}px`,
    duration: `${(9 + Math.random() * 16).toFixed(1)}s`,
    delay: `${(-Math.random() * 20).toFixed(1)}s`,
    opacity: (big ? 0.09 : 0.34 + Math.random() * 0.5).toFixed(2),
    drift: `${(Math.random() * 34 - 17).toFixed(0)}px`,
    big,
  }
})

export function DreamScene() {
  const charmMountRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const mount = charmMountRef.current
    if (!mount) return
    return initCharmScene(mount)
  }, [])

  return <>
    <div className="scenery" aria-hidden="true">
      <div className="bg-stage">
        {/* day layers */}
        <img className="bg-layer layer-sky day-only" src={sky} alt="" draggable={false} />
        <img className="bg-layer layer-far day-only" src={farMountain} alt="" draggable={false} />
        <div className="cloud-track day-only">
          <img src={clouds} alt="" draggable={false} />
          <img className="is-flipped" src={clouds} alt="" draggable={false} />
          <img src={clouds} alt="" draggable={false} />
          <img className="is-flipped" src={clouds} alt="" draggable={false} />
        </div>
        <img className="bg-layer layer-close day-only" src={closeMountain} alt="" draggable={false} />
        {/* night layers */}
        <img className="bg-layer layer-sky night-only" src={skyNight} alt="" draggable={false} />
        <img className="bg-layer layer-far night-only" src={closeMountainNight} alt="" draggable={false} />
        <div className="cloud-track night-only">
          <img src={mossRockNight} alt="" draggable={false} />
          <img className="is-flipped" src={mossRockNight} alt="" draggable={false} />
          <img src={mossRockNight} alt="" draggable={false} />
          <img className="is-flipped" src={mossRockNight} alt="" draggable={false} />
        </div>
        <img className="bg-layer layer-close night-only" src={cloudsNight} alt="" draggable={false} />
      </div>
      <div className="bg-bloom bloom-a" />
      <div className="bg-bloom bloom-b" />
      <div className="bg-orbs"><i /><i /><i /></div>
      <div className="bg-rays" />
      <div className="bg-haze" />
      <div className="bg-vignette" />
      <div className="bg-grain" />
    </div>

    {/* 3D gun + charm layer sits above the moss rock and below the woman */}
    <div id="charmCanvas" ref={charmMountRef} className="charm-canvas" aria-hidden="true" />

    <div className="overlay-stage moss-stage" aria-hidden="true">
      <img className="bg-layer layer-moss day-only" src={mossRock} alt="" draggable={false} />
      <img className="bg-layer layer-moss night-only" src={farMountainNight} alt="" draggable={false} />
    </div>
    <div className="overlay-stage moss-lip" aria-hidden="true">
      <img className="bg-layer day-only" src={mossRock} alt="" draggable={false} />
      <img className="bg-layer night-only" src={farMountainNight} alt="" draggable={false} />
    </div>
    <div className="overlay-stage moss-shadow" aria-hidden="true" />
    <div className="overlay-stage char-stage" aria-hidden="true">
      <img className="bg-layer layer-character day-only" src={character} alt="" draggable={false} />
      <img className="bg-layer layer-character layer-character-night night-only" src={characterNight} alt="" draggable={false} />
    </div>

    <div className="dust" aria-hidden="true">
      {MOTES.map((mote, index) => (
        <span
          key={index}
          className={mote.big ? 'mote big' : 'mote'}
          style={{
            left: mote.left,
            top: mote.top,
            '--s': mote.size,
            '--d': mote.duration,
            '--delay': mote.delay,
            '--o': mote.opacity,
            '--dx': mote.drift,
          } as React.CSSProperties}
        />
      ))}
    </div>
  </>
}
