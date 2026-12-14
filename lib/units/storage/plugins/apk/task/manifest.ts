import ApkReader from '@devicefarmer/adbkit-apkreader'

export default async function(file: {path: string}) {
  const reader = await ApkReader.open(file.path)
  const manifest = await reader.readManifest()
  const app = manifest.application

  // Apps with alternate icons can declare disabled aliases before the default launcher.
  if (app.launcherActivities) {
    app.launcherActivities = app.launcherActivities.filter(activity => activity.enabled !== false)
  }
  return manifest
}
