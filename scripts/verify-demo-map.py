"""Check actual visible map tiles in the local demo with Firefox and Selenium."""
import os
from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait

options = webdriver.FirefoxOptions()
options.add_argument("-headless")
os.environ["MOZ_REMOTE_ALLOW_SYSTEM_ACCESS"] = "1"
with webdriver.Firefox(options=options, service=Service(os.getenv("GECKODRIVER"))) as browser:
    browser.get("http://127.0.0.1:8010")
    wait = WebDriverWait(browser, 25)
    wait.until(lambda d: d.find_element(By.XPATH, "//button[contains(.,'Explorar demonstração local')]")).click()
    def loaded(d):
        return d.execute_script("""
            const map = document.querySelector('.farm-map__canvas');
            return !!map && map.querySelectorAll('.leaflet-overlay-pane path').length > 0 &&
              [...map.querySelectorAll('img.leaflet-tile-loaded')].some(
                t => t.complete && t.naturalWidth > 0 && t.src.startsWith('https://tile.openstreetmap.org/')
              );
        """)
    wait.until(loaded)
    browser.find_element(By.CSS_SELECTOR, 'a[href="/talhoes"]').click()
    wait.until(loaded)
    browser.refresh()
    wait.until(loaded)
    try:
        browser.set_context("chrome")
        browser.execute_script("Services.io.offline = true")
        browser.set_context("content")
        browser.refresh()
        wait.until(lambda d: d.execute_script("return !navigator.onLine && !!document.querySelector('.leaflet-overlay-pane path')"))
    finally:
        browser.set_context("chrome")
        browser.execute_script("Services.io.offline = false")
        browser.set_context("content")
    browser.refresh()
    wait.until(loaded)
    print("Polígonos disponíveis offline e cartografia recuperada após reconexão.")
    print("Mapa com cartografia e polígonos na Visão geral, em Talhões e após recarga.")
