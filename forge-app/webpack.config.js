const path = require('path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const TerserPlugin = require('terser-webpack-plugin');

// webpack 5.114 minifies JavaScript with its own minifier by default. With its
// compress step on, React never renders in the bundles it writes, so both
// bundles are minified with terser.
const optimization = {
  minimizer: [new TerserPlugin()],
};

// Common module rules
const moduleRules = {
  rules: [
    {
      test: /\.(js|jsx)$/,
      exclude: /node_modules/,
      use: {
        loader: 'babel-loader',
        options: {
          presets: [
            '@babel/preset-env',
            // Babel 8 flips preset-react's default runtime to "automatic"; pin
            // "classic" to preserve the existing JSX transform (the frontend
            // files import React explicitly).
            ['@babel/preset-react', { runtime: 'classic' }],
          ],
        },
      },
    },
    {
      test: /\.css$/i,
      use: [MiniCssExtractPlugin.loader, 'css-loader', 'postcss-loader'],
    },
  ],
};

// Export multiple configurations for different entry points
module.exports = [
  // Frontend configuration (issue panel)
  {
    mode: 'production',
    entry: './src/frontend/app.jsx',
    output: {
      path: path.resolve(__dirname, 'static/frontend'),
      filename: 'app.js',
      clean: true,
    },
    module: moduleRules,
    optimization,
    plugins: [
      new HtmlWebpackPlugin({
        template: './src/frontend/index.html',
        filename: 'index.html',
      }),
      new MiniCssExtractPlugin({
        filename: 'app.css',
      }),
    ],
    resolve: {
      extensions: ['.js', '.jsx'],
    },
  },
  // Settings configuration (admin page)
  {
    mode: 'production',
    entry: './src/frontend/settings.jsx',
    output: {
      path: path.resolve(__dirname, 'static/settings'),
      filename: 'settings.js',
      clean: true,
    },
    module: moduleRules,
    optimization,
    plugins: [
      new HtmlWebpackPlugin({
        template: './src/frontend/index.html',
        filename: 'index.html',
      }),
      new MiniCssExtractPlugin({
        filename: 'settings.css',
      }),
    ],
    resolve: {
      extensions: ['.js', '.jsx'],
    },
  },
];