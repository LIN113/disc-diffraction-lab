# Disc Diffraction Lab

在桌面浏览器里预览封面刻到光盘数据面后的效果。导入图片后，移动鼠标倾斜光盘，观察刻纹细节、明暗与虹彩如何随角度变化。图片在浏览器本地处理。

![蓝光彩色衍射预览，倾斜的盘面两侧呈现不同颜色](docs/assets/disc-diffraction-preview.jpg)

## 本地运行

下载项目后，用启用了 WebGL 的桌面浏览器打开 [frontend/index.html](frontend/index.html)。也可以在仓库根目录启动本地预览服务。

```bash
python -m http.server 4173 --bind 127.0.0.1 --directory frontend
```

启动后访问 [本地预览](http://127.0.0.1:4173/)。

## 使用方式

1. 选择或拖入一张 PNG、JPG 或 WebP 图片。
2. 选择 CD、DVD 或蓝光。CD 支持灰阶，DVD 和蓝光可选灰阶或彩色衍射。页面默认使用蓝光彩色衍射，模拟视距约为 30 cm。
3. 调整图片缩放、刻纹强度和衍射强度。将鼠标移到预览区观察不同角度，点击「视角复位」回到初始位置。也可以按 `Tab` 将焦点移到盘面，再用方向键转动，按 `Home` 复位。

## 模拟原理

1. **模拟写入。** 将图片转换到线性光强空间，沿标称螺旋轨道按有限长度的记录帧采样，再计算灰阶或红、绿、蓝与暗纹的面积比例。细线在采样时会被平均。 [轨道记录模型](frontend/recording.js)
2. **模拟观察。** WebGL 根据轨道方向、光源和视角计算衍射光。彩色图案主要在两个相对的区域显色。蓝光彩色预设还模拟了纠错区带来的杂散光与细暗弧。 [盘面光学渲染](frontend/optics.js)

模型使用标称盘片参数与简化光源，适用于刻录前的视觉预览。实际成像取决于盘片、刻录参数和观察时的照明条件。

## 参考与致谢

- 光盘盘面绘图和刻录项目。 [DiscImageStudio](https://github.com/JiaFeiMiao-K-Cat/DiscImageStudio) · [CDImage](https://github.com/arduinocelentano/cdimage)
- 彩色衍射、轨道面积混合和实盘参考。 [RayInk](https://github.com/r-value/RayInk)
- 光谱到人眼颜色响应的解析近似。 [Wyman、Sloan 和 Shirley 的论文](https://jcgt.org/published/0002/02/01/)
- 鼠标倾斜和全息材质的交互参考。 [Kimi 全息卡片示例](https://www.kimi.com/showcases/websites/pokemon-holographic-card) · [Pokémon Cards CSS](https://github.com/simeydotme/pokemon-cards-css)
