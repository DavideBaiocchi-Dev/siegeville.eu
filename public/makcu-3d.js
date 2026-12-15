import * as THREE from 'https://esm.sh/three@0.170.0';
import { OrbitControls } from 'https://esm.sh/three@0.170.0/examples/jsm/controls/OrbitControls.js';
import { ThreeMFLoader } from 'https://esm.sh/three@0.170.0/examples/jsm/loaders/3MFLoader.js';
import { STLLoader } from 'https://esm.sh/three@0.170.0/examples/jsm/loaders/STLLoader.js';
import { RoomEnvironment } from 'https://esm.sh/three@0.170.0/examples/jsm/environments/RoomEnvironment.js';

const MODELS = {
    siegeville: {
        url: '/hardware/SiegevilleMakcu2.3mf',
        type: '3mf',
        addLogo: true,
        isAssembly: true,
    },
    r6s: {
        url: '/hardware/Siegeville_sei.3mf',
        type: '3mf',
        addLogo: false,
        whiteRecessLogo: true,
        isAssembly: true,
    },
};

function initMakcu3D() {
    const mount = document.getElementById('sv-makcu-3d-canvas');
    if (!mount) return;

    const scene = new THREE.Scene();

    const width = mount.clientWidth || 720;
    const height = mount.clientHeight || 500;

    const camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 200);
    camera.position.set(6.4, 6.6, 8.6);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.92;
    mount.innerHTML = '';
    mount.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.45;

    scene.add(new THREE.HemisphereLight(0xd8dde5, 0x2e3238, 0.72));

    const keyLight = new THREE.DirectionalLight(0xffffff, 0.98);
    keyLight.position.set(7, 13, 9);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xcbd5e1, 0.48);
    fillLight.position.set(-8, 6, -6);
    scene.add(fillLight);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.enablePan = false;
    controls.minDistance = 5.5;
    controls.maxDistance = 18;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 1.25;

    const topPlateMat = new THREE.MeshStandardMaterial({
        color: 0x181a20,
        roughness: 0.46,
        metalness: 0.08,
        side: THREE.DoubleSide,
    });
    const pcbMat = new THREE.MeshStandardMaterial({
        color: 0x5c6168,
        roughness: 0.68,
        metalness: 0.05,
        side: THREE.DoubleSide,
    });
    const metalPortMat = new THREE.MeshStandardMaterial({
        color: 0x89909a,
        roughness: 0.42,
        metalness: 0.25,
        side: THREE.DoubleSide,
    });
    const chipMat = new THREE.MeshStandardMaterial({
        color: 0x4b5057,
        roughness: 0.68,
        metalness: 0.05,
        side: THREE.DoubleSide,
    });
    const edgeLineMat = new THREE.LineBasicMaterial({
        color: 0x3b4250,
        transparent: true,
        opacity: 0.36,
    });

    const texLoader = new THREE.TextureLoader();
    const logoPromise = new Promise((resolve) => {
        texLoader.load(
            '/side_emblem_transparent.png',
            (tex) => {
                tex.colorSpace = THREE.SRGBColorSpace;
                tex.anisotropy = 8;
                resolve(tex);
            },
            undefined,
            () => resolve(null)
        );
    });

    const threeMfLoader = new ThreeMFLoader();
    const stlLoader = new STLLoader();
    const cache = {};
    let activeWrapper = null;
    let loadSeq = 0;

    const topPlateVertexColorMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.46,
        metalness: 0.08,
        side: THREE.DoubleSide,
    });

    function colorizeRecessedLogo(geometry) {
        const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
        g.computeVertexNormals();
        const pos = g.attributes.position;
        const count = pos.count;
        const colors = new Float32Array(count * 3);

        const black = new THREE.Color(0x181a20);
        const white = new THREE.Color(0xf5f7fa);

        for (let i = 0; i < count; i += 3) {
            const y0 = pos.getY(i), y1 = pos.getY(i + 1), y2 = pos.getY(i + 2);
            const maxY = Math.max(y0, y1, y2);

            // Plate surface sits at Y=7.5 (bottom at 4.5); the raised 3D logo extrudes up to Y=8.3
            const isRaisedLogo = maxY > 7.85;
            const c = isRaisedLogo ? white : black;

            for (let k = 0; k < 3; k++) {
                const idx = (i + k) * 3;
                colors[idx] = c.r;
                colors[idx + 1] = c.g;
                colors[idx + 2] = c.b;
            }
        }
        g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        return g;
    }

    function prepareModel(rawObj, cfg, logoTex) {
        let topPlateMaxY = 8.3;
        let topCenterX = 34.25;
        let topCenterZ = 13.8;

        rawObj.traverse((child) => {
            if (!child.isMesh) return;
            child.geometry.computeVertexNormals();
            child.geometry.computeBoundingBox();

            const bb = child.geometry.boundingBox;
            const size = new THREE.Vector3();
            const center = new THREE.Vector3();
            bb.getSize(size);
            bb.getCenter(center);

            if (!cfg.isAssembly) {
                child.material = topPlateMat;
            } else if (bb.min.y >= 4.0 && size.x > 50) {
                if (cfg.whiteRecessLogo) {
                    child.geometry = colorizeRecessedLogo(child.geometry);
                    child.material = topPlateVertexColorMat;
                } else {
                    child.material = topPlateMat;
                }
                topPlateMaxY = bb.max.y;
                topCenterX = center.x;
                topCenterZ = 13.8;
            } else if (bb.max.y <= 1.6 && size.x > 50) {
                child.material = pcbMat;
            } else if (size.y > 5.0 && bb.max.z > 35) {
                child.material = metalPortMat;
            } else if (size.x < 10 && size.z < 10) {
                child.material = metalPortMat;
            } else {
                child.material = chipMat;
            }

            const edgesGeo = new THREE.EdgesGeometry(child.geometry, 26);
            const lines = new THREE.LineSegments(edgesGeo, edgeLineMat);
            child.add(lines);
        });

        if (cfg.addLogo && logoTex) {
            const logoMat = new THREE.MeshBasicMaterial({
                map: logoTex,
                color: 0xffffff,
                transparent: true,
                alphaTest: 0.08,
                polygonOffset: true,
                polygonOffsetFactor: -2,
            });
            const logoMesh = new THREE.Mesh(new THREE.PlaneGeometry(23.5, 23.5), logoMat);
            logoMesh.rotation.x = -Math.PI / 2;
            logoMesh.position.set(topCenterX, topPlateMaxY + 0.1, topCenterZ);
            rawObj.add(logoMesh);
        }

        // For single-plate Z-up models (Orca 3MF / STL), auto-lay flat so thinnest axis is Y
        if (!cfg.isAssembly) {
            const box0 = new THREE.Box3().setFromObject(rawObj);
            const sz0 = new THREE.Vector3();
            box0.getSize(sz0);
            if (sz0.z <= sz0.x && sz0.z <= sz0.y) {
                rawObj.rotation.x = -Math.PI / 2;
            } else if (sz0.x <= sz0.y && sz0.x <= sz0.z) {
                rawObj.rotation.z = Math.PI / 2;
            }
            rawObj.updateMatrixWorld(true);
        }

        const fullBox = new THREE.Box3().setFromObject(rawObj);
        const fullSize = new THREE.Vector3();
        const fullCenter = new THREE.Vector3();
        fullBox.getSize(fullSize);
        fullBox.getCenter(fullCenter);

        const maxDim = Math.max(fullSize.x, fullSize.y, fullSize.z) || 1;
        const normScale = 6.5 / maxDim;

        const inner = new THREE.Group();
        rawObj.position.sub(fullCenter);
        inner.add(rawObj);

        const wrapper = new THREE.Group();
        wrapper.add(inner);
        wrapper.scale.setScalar(normScale);
        wrapper.rotation.y = cfg.isAssembly ? Math.PI - 0.35 : -0.35;
        return wrapper;
    }

    async function showVersion(key) {
        const cfg = MODELS[key] || MODELS.siegeville;
        const mySeq = ++loadSeq;

        if (cache[key]) {
            if (activeWrapper) scene.remove(activeWrapper);
            activeWrapper = cache[key];
            scene.add(activeWrapper);
            return;
        }

        const logoTex = await logoPromise;

        const onLoaded = (obj) => {
            if (mySeq !== loadSeq) return;
            const wrapper = prepareModel(obj, cfg, logoTex);
            cache[key] = wrapper;
            if (activeWrapper) scene.remove(activeWrapper);
            activeWrapper = wrapper;
            scene.add(activeWrapper);
        };

        if (cfg.type === 'stl') {
            stlLoader.load(
                cfg.url,
                (geo) => {
                    const mesh = new THREE.Mesh(geo, topPlateMat);
                    const grp = new THREE.Group();
                    grp.add(mesh);
                    onLoaded(grp);
                },
                undefined,
                (err) => console.error('Failed to load STL:', cfg.url, err)
            );
        } else {
            threeMfLoader.load(
                cfg.url,
                onLoaded,
                undefined,
                (err) => console.error('Failed to load 3MF:', cfg.url, err)
            );
        }
    }

    // Wire version buttons + SellAuth checkout variant
    const versionBtns = document.querySelectorAll('.sv-hw-ver-btn');
    const buyBtn = document.getElementById('sv-hw-buy-btn');

    versionBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            versionBtns.forEach((b) => b.classList.remove('is-selected'));
            btn.classList.add('is-selected');
            const ver = btn.getAttribute('data-version') || 'siegeville';
            const vid = btn.getAttribute('data-variant-id');
            if (buyBtn && vid) {
                buyBtn.setAttribute(
                    'data-sellauth-cart',
                    JSON.stringify([{ productId: 1027215, variantId: Number(vid), quantity: 1 }])
                );
            }
            showVersion(ver);
        });
    });

    const btnAuto = document.getElementById('sv-3d-autorotate');
    const btnReset = document.getElementById('sv-3d-reset');

    if (btnAuto) {
        btnAuto.addEventListener('click', () => {
            controls.autoRotate = !controls.autoRotate;
            btnAuto.classList.toggle('is-active', controls.autoRotate);
            btnAuto.textContent = controls.autoRotate ? 'Auto-Rotate: ON' : 'Auto-Rotate: OFF';
        });
    }
    if (btnReset) {
        btnReset.addEventListener('click', () => {
            camera.position.set(6.4, 6.6, 8.6);
            controls.target.set(0, 0, 0);
            controls.update();
        });
    }

    function onResize() {
        const w = mount.clientWidth || 720;
        const h = mount.clientHeight || 500;
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
    }
    window.addEventListener('resize', onResize);

    // Load default version
    showVersion('siegeville');

    const clock = new THREE.Clock();
    function animate() {
        requestAnimationFrame(animate);
        const t = clock.getElapsedTime();
        if (activeWrapper) {
            activeWrapper.position.y = Math.sin(t * 1.35) * 0.06;
        }
        controls.update();
        renderer.render(scene, camera);
    }
    animate();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initMakcu3D);
} else {
    initMakcu3D();
}
