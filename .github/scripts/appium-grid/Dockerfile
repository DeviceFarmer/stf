# The Selenium Grid jar for ../install-appium-grid.sh. SeleniumHQ publishes the jar as
# a GitHub release asset and in this image, and Dependabot can only watch the image.
# The digest is the checksum: Docker refuses content that does not match it.
FROM selenium/base:4.55.0@sha256:58781190209875a26a0532f2d722b20aab6da2bfe24bc05db9a299e995e16897 AS grid

FROM scratch
COPY --from=grid /opt/selenium/selenium-server.jar /
